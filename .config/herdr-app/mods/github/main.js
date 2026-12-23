import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, Scrollbar, InputState, Input } from "gpui-base";
import { exec, theme, props, window, checking, knownAgents, notify } from "herdr";
import { startWork } from "./work.js";

// Whose work to list until someone types another name in the panel.
const DEFAULT_USER = "jpechaves";
const EVERY = 5 * 60 * 1000;
// While checks run, look again sooner.
const PENDING_EVERY = 60 * 1000;
const LIMIT = "100";
const VALID_USER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const FILTERS = [["all", "All"], ["prs", "PRs"], ["review", "Review"], ["issues", "Issues"]];

function ago(iso) {
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  if (s < 86400 * 30) return `${Math.floor(s / 86400)}d`;
  return `${Math.floor(s / (86400 * 30))}mo`;
}

async function gh(args) {
  const r = await exec("gh", args, { timeout: 60000 });
  if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || `gh exited ${r.code}`);
  return JSON.parse(r.stdout);
}

// role: "--assignee", "--author", "--review-requested" or "--reviewed-by".
function search(kind, role, user) {
  const fields = kind === "prs"
    ? "number,title,repository,url,updatedAt,isDraft,labels,author"
    : "number,title,repository,url,updatedAt,labels";
  return gh(["search", kind, role, user, "--state", "open", "--sort", "updated", "--limit", LIMIT, "--json", fields]);
}

// PRs assigned to or opened by the user, once each; `mine` marks the ones they opened.
async function pullRequests(user) {
  const [assigned, authored] = await Promise.all([search("prs", "--assignee", user), search("prs", "--author", user)]);
  const byUrl = new Map(assigned.map((p) => [p.url, { ...p, assigned: true }]));
  for (const p of authored) byUrl.set(p.url, { ...(byUrl.get(p.url) ?? p), mine: true });
  // To review: asked to review, or already reviewed someone else's (GitHub drops the request once you review).
  const [requested, reviewed] = await Promise.all([search("prs", "--review-requested", user), search("prs", "--reviewed-by", user)]);
  const others = reviewed.filter((p) => p.author?.login?.toLowerCase() !== user.toLowerCase());
  for (const p of [...requested, ...others]) byUrl.set(p.url, { ...(byUrl.get(p.url) ?? p), review: true });
  return [...byUrl.values()].sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
}

// CI state of each PR's last commit, keyed by URL (null: no checks).
const CI_FIELDS = "nodes{... on PullRequest{url commits(last:1){nodes{commit{statusCheckRollup{state}}}}}}";
const CI_QUERY = `query($a:String!,$b:String!){a:search(query:$a,type:ISSUE,first:100){${CI_FIELDS}} b:search(query:$b,type:ISSUE,first:100){${CI_FIELDS}}}`;
async function ciStates(user) {
  const data = (await gh(["api", "graphql", "-f", `a=is:pr is:open assignee:${user}`,
    "-f", `b=is:pr is:open author:${user}`, "-f", `query=${CI_QUERY}`])).data ?? {};
  const map = {};
  for (const n of [...(data.a?.nodes ?? []), ...(data.b?.nodes ?? [])]) {
    if (n?.url) map[n.url] = n.commits?.nodes?.[0]?.commit?.statusCheckRollup?.state ?? null;
  }
  return map;
}

// Where each PR to review stands, keyed by URL: did the user review or comment, and was that after its last commit?
const REVIEW_FIELDS = `nodes{... on PullRequest{url commits(last:1){nodes{commit{committedDate}}}
  reviews(last:20,author:$user){nodes{submittedAt}} comments(last:100){nodes{author{login} createdAt}}}}`;
const REVIEW_QUERY = `query($a:String!,$b:String!,$user:String!){a:search(query:$a,type:ISSUE,first:100){${REVIEW_FIELDS}} b:search(query:$b,type:ISSUE,first:100){${REVIEW_FIELDS}}}`;
async function reviewStates(user) {
  const data = (await gh(["api", "graphql", "-f", `a=is:pr is:open review-requested:${user}`,
    "-f", `b=is:pr is:open reviewed-by:${user}`, "-f", `user=${user}`, "-f", `query=${REVIEW_QUERY}`])).data ?? {};
  const map = {};
  for (const n of [...(data.a?.nodes ?? []), ...(data.b?.nodes ?? [])]) {
    if (!n?.url) continue;
    const comments = n.comments.nodes.filter((c) => c.author?.login?.toLowerCase() === user.toLowerCase());
    const mine = [...n.reviews.nodes.map((x) => x.submittedAt), ...comments.map((c) => c.createdAt)].filter(Boolean).sort().at(-1);
    const commit = n.commits.nodes[0]?.commit.committedDate ?? "";
    map[n.url] = !mine ? "todo" : commit > mine ? "changed" : "reviewed";
  }
  return map;
}

// `order`: what needs you comes first in the Review tab.
const REVIEW_LOOK = {
  todo: { label: "to review", color: "accent", order: 0 },
  changed: { label: "new commits", color: "ansi3", order: 1 },
  reviewed: { label: "reviewed", color: "dim", order: 2 },
};

const CI_LOOK = {
  SUCCESS: { label: "passing", color: "ansi2" },
  FAILURE: { label: "failing", color: "ansi1" },
  ERROR: { label: "error", color: "ansi1" },
  PENDING: { label: "running", color: "blocked", pulse: true },
  EXPECTED: { label: "waiting", color: "blocked", pulse: true },
};

function load(key, fallback) {
  if (checking()) return fallback;
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
}
function save(key, value) {
  if (!checking()) localStorage.setItem(key, JSON.stringify(value));
}

export default class GitHub extends View {
  init(_props, cx) {
    this.prs = []; this.issues = []; this.ci = {}; this.reviews = {}; this.error = null; this.loading = false; this.loadedAt = 0;
    this.folded = load("folded", {});
    this.filter = load("filter", "all");
    this.user = load("user", DEFAULT_USER);
    this.request = 0;

    this.input = InputState.new({ placeholder: "GitHub user" });
    this.input.set_value(this.user);
    this.input.on("submit", (_e, cx) => this.setUser(this.input.value(), cx));
    this.input.on("focus", (_e, cx) => { this.typing = true; cx.notify(); });
    this.input.on("blur", (_e, cx) => {
      this.typing = false;
      // Leaving the field without Enter puts the current name back.
      if (this.input.value().trim().replace(/^@/, "") !== this.user) this.input.set_value(this.user);
      this.badUser = false;
      cx.notify();
    });

    if (checking()) return;
    this.refresh(cx);
    // Check once a minute; fetch when the data is older than EVERY and the window is shown.
    cx.timer.every(60000, (cx) => {
      if (window()?.visible === false) return;
      const pending = Object.values(this.ci).some((s) => s === "PENDING" || s === "EXPECTED");
      if (Date.now() - this.loadedAt >= (pending ? PENDING_EVERY : EVERY)) this.refresh(cx);
      else cx.notify(); // keeps the "updated 3m" labels current
    });
  }

  setUser(raw, cx) {
    const user = raw.trim().replace(/^@/, "");
    if (!VALID_USER.test(user)) { this.badUser = true; cx.notify(); return; }
    this.badUser = false;
    this.input.set_value(user);
    this.input.blur();
    if (user === this.user) { this.refresh(cx); return; }
    this.user = user; save("user", user);
    this.prs = []; this.issues = []; this.ci = {}; this.reviews = {}; this.error = null; this.ciError = null; this.loadedAt = 0;
    this.refresh(cx, true);
  }

  setFilter(filter, cx) {
    this.filter = filter; save("filter", filter);
    cx.notify();
  }

  // force: start over even if a fetch is running (a new user); the older answer is dropped.
  refresh(cx, force = false) {
    if (this.loading && !force) return;
    const request = ++this.request, user = this.user;
    this.loading = true;
    cx.notify();
    cx.spawn(async (cx) => {
      let prs, issues, ci, reviews, error = null, ciError = null;
      try {
        [prs, issues, ci, reviews] = await Promise.all([pullRequests(user), search("issues", "--assignee", user),
          ciStates(user).catch((e) => { ciError = String(e?.message ?? e); return null; }),
          reviewStates(user).catch((e) => { console.log("review states failed", e); return null; })]);
      } catch (e) {
        error = String(e?.message ?? e);
      }
      if (request !== this.request) return;
      if (!error) { this.prs = prs; this.issues = issues; }
      if (ci) this.ci = ci;
      if (reviews) this.reviews = reviews;
      this.error = error; this.ciError = ciError;
      this.loading = false; this.loadedAt = Date.now();
      cx.notify();
    });
  }

  // Opens or closes the agent choice under a row.
  choose(url, cx) {
    this.choosing = this.choosing === url ? null : url;
    cx.notify();
    if (!this.choosing) return;
    cx.spawn(async (cx) => {
      try { this.agents = (await knownAgents()).filter((a) => a.installed); }
      catch (e) { this.choosing = null; notify({ title: "Couldn't list agents", body: String(e?.message ?? e), level: "error" }); }
      cx.notify();
    });
  }

  start(item, kind, agent, cx) {
    if (this.starting) return;
    this.starting = item.url; this.choosing = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try { await startWork(item, kind, agent, cx); }
      catch (e) { notify({ title: `Couldn't start #${item.number}`, body: String(e?.message ?? e), level: "error" }); }
      this.starting = null;
      cx.notify();
    });
  }

  workButton(item, kind, t) {
    const label = this.starting === item.url ? "Starting…" : kind === "pr" ? "Review" : "Fix";
    return h_flex().id(`gh-work-${item.url}`).flex_none().px(7).py(2).gap(4).items_center().rounded(5)
      .bg(t.accent + "26").text_size(10.5).font_medium().text_color(t.accent).hover((s) => s.bg(t.accent + "40"))
      .tooltip(`${kind === "pr" ? "Review" : "Fix"} with an agent in a new worktree`)
      .on_click((_e, cx) => { cx.stop_propagation(); this.choose(item.url, cx); })
      .child(svg(`mods/github/${kind === "pr" ? "review" : "fix"}.svg`).size(11).flex_none().text_color(t.accent))
      .child(label);
  }

  agentChoice(item, kind, t) {
    return h_flex().gap(4).flex_wrap().pt(3).children((this.agents ?? []).map((a) =>
      div().id(`gh-agent-${a.key}-${item.url}`).px(7).py(2).rounded(5).bg(t.raised)
        .text_size(11).text_color(t.foreground).hover((s) => s.bg(t.selected))
        .on_click((_e, cx) => { cx.stop_propagation(); this.start(item, kind, a, cx); })
        .child(a.name)));
  }

  row(item, kind, t) {
    const done = this.filter === "review" && this.reviews[item.url] === "reviewed";
    return v_flex().id(`gh-${kind}-${item.url}`).flex_none().px(8).py(5).gap(2).rounded(7)
      .cursor_pointer().hover((s) => s.bg(t.hover))
      .tooltip(item.url)
      .on_click(() => exec("open", [item.url]))
      .child(h_flex().gap(6).items_center().text_size(11).text_color(t.dim)
        .child(svg(`mods/github/${kind === "pr" ? "github" : "issue"}.svg`).size(12).flex_none()
          .text_color(kind === "pr" ? t.ansi5 : t.ansi2))
        .child(div().flex_none().child(`#${item.number}`))
        .when(Boolean(item.mine), (el) => el.child(div().px(4).rounded(3).border_1().border_color(t.border).text_size(10)
          .child("author")))
        .when(Boolean(item.isDraft), (el) => el.child(div().px(4).rounded(3).border_1().border_color(t.border).text_size(10).child("draft")))
        .when(Boolean(item.review), (el) => el.child(this.reviewBadge(item, t)))
        .child(div().flex_1())
        .when(kind === "pr", (el) => el.child(this.ciBadge(item, t)))
        .child(div().flex_none().child(ago(item.updatedAt)))
        .child(this.workButton(item, kind, t)))
      .child(div().text_size(12.5).text_color(item.isDraft || done ? t.muted : t.foreground).child(item.title))
      .when((item.labels?.length ?? 0) > 0, (el) => el.child(h_flex().gap(4).flex_wrap().pt(1).children(item.labels.slice(0, 4).map((l) =>
        div().px(5).rounded(4).text_size(10).text_color(t.muted).bg(`#${l.color}33`).child(l.name)))))
      .when(this.choosing === item.url, (el) => el.child(this.agentChoice(item, kind, t)));
  }

  reviewBadge(item, t) {
    const look = this.reviewLook(item);
    return div().min_w(0).truncate().px(4).rounded(3).border_1().border_color(t[look.color]).text_color(t[look.color]).text_size(10).child(look.label);
  }

  // Plain "review" until its state is known.
  reviewLook(item) {
    return REVIEW_LOOK[this.reviews[item.url]] ?? { label: "review", color: "accent", order: 0 };
  }

  ciBadge(item, t) {
    if (!(item.url in this.ci)) return div();
    const look = CI_LOOK[this.ci[item.url]] ?? { label: "no checks", color: "dim" };
    const dot = div().size(7).rounded(4).flex_none().bg(t[look.color]);
    return h_flex().id(`gh-ci-${item.url}`).flex_none().gap(4).items_center().text_color(t[look.color])
      .tooltip(`CI: ${look.label}`)
      .on_click((_e, cx) => { cx.stop_propagation(); exec("open", [`${item.url}/checks`]); })
      .child(look.pulse ? dot.loop("opacity", { from: 0.3, to: 1, period: 1200 }) : dot)
      .child(look.label);
  }

  // One group per repo, most recently active first; PRs before issues inside.
  groups() {
    const by = new Map();
    const add = (item, kind) => {
      const repo = item.repository?.nameWithOwner ?? "unknown";
      const g = by.get(repo) ?? { repo, prs: [], issues: [], latest: "" };
      (kind === "pr" ? g.prs : g.issues).push(item);
      if (item.updatedAt > g.latest) g.latest = item.updatedAt;
      by.set(repo, g);
    };
    if (this.filter === "all") this.prs.forEach((i) => add(i, "pr"));
    if (this.filter === "prs") this.prs.filter((p) => p.assigned || p.mine).forEach((i) => add(i, "pr"));
    if (this.filter === "review") this.prs.filter((p) => p.review)
      .sort((a, b) => this.reviewLook(a).order - this.reviewLook(b).order).forEach((i) => add(i, "pr"));
    if (this.filter === "all" || this.filter === "issues") this.issues.forEach((i) => add(i, "issue"));
    return [...by.values()].sort((a, b) => (a.latest < b.latest ? 1 : -1));
  }

  toggle(repo, cx) {
    this.folded[repo] = !this.folded[repo];
    save("folded", this.folded);
    cx.notify();
  }

  section(g, t) {
    const folded = this.folded[g.repo];
    const [owner, name] = g.repo.includes("/") ? g.repo.split("/") : ["", g.repo];
    const counts = [g.prs.length && `${g.prs.length} PR${g.prs.length > 1 ? "s" : ""}`,
      g.issues.length && `${g.issues.length} issue${g.issues.length > 1 ? "s" : ""}`].filter(Boolean).join(" · ");
    const failing = g.prs.some((p) => ["FAILURE", "ERROR"].includes(this.ci[p.url]));
    return v_flex().flex_none().gap(1)
      .child(h_flex().id(`gh-head-${g.repo}`).h(28).px(8).gap(6).items_center().rounded(7).cursor_pointer()
        .text_size(12).hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => this.toggle(g.repo, cx))
        .child(div().w(10).flex_none().text_color(t.dim).child(folded ? "▸" : "▾"))
        .child(h_flex().min_w(0).flex_1()
          .child(div().flex_none().text_color(t.dim).child(owner ? `${owner}/` : ""))
          .child(div().min_w(0).truncate().font_medium().child(name)))
        .when(failing, (el) => el.child(div().size(7).rounded(4).flex_none().bg(t.ansi1)))
        .child(div().flex_none().text_size(10.5).text_color(t.dim).child(counts)))
      .when(!folded, (el) => el.child(v_flex().pl(10).gap(1)
        .children([...g.prs.map((i) => this.row(i, "pr", t)), ...g.issues.map((i) => this.row(i, "issue", t))])));
  }

  controls(t) {
    const count = { all: this.prs.length + this.issues.length, prs: this.prs.filter((p) => p.assigned || p.mine).length,
      review: this.prs.filter((p) => p.review).length, issues: this.issues.length };
    const segment = ([id, label]) => {
      const on = this.filter === id;
      return h_flex().id(`gh-filter-${id}`).flex_auto().h(24).px(6).gap(5).items_center().justify_center().rounded(6)
        .cursor_pointer().text_size(11.5)
        .when(on, (el) => el.bg(t.background).font_medium()).text_color(on ? t.foreground : t.muted)
        .when(!on, (el) => el.hover((s) => s.text_color(t.foreground)))
        .on_click((_e, cx) => this.setFilter(id, cx))
        .child(label)
        .when(this.loadedAt > 0, (el) => el.child(div().text_size(10).text_color(t.dim).child(String(count[id]))));
    };
    return v_flex().flex_none().px(10).pb(8).gap(6)
      .child(h_flex().id("gh-user").h(28).px(8).gap(4).items_center().rounded(7).border_1()
        .border_color(this.badUser ? t.ansi1 : this.typing ? t.accent : t.border).cursor_text()
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .child(div().flex_none().text_size(12).text_color(t.dim).child("@"))
        .child(Input.new(this.input).flex_1().h_full().text_size(12).text_color(t.foreground)))
      .when(Boolean(this.badUser), (el) => el.child(div().px(2).text_size(11).text_color(t.ansi1)
        .child("Not a valid GitHub username. Esc to cancel.")))
      .child(h_flex().p(2).gap(2).rounded(8).bg(t.raised).children(FILTERS.map(segment)));
  }

  render(cx) {
    const t = theme(), bare = props()?.bare === true;
    const status = this.loading ? "Refreshing…" : this.loadedAt ? `Updated ${ago(new Date(this.loadedAt).toISOString())}` : "";
    const groups = this.groups();
    const empty = { prs: "No open PRs", review: "No PRs to review", issues: "No assigned issues" }[this.filter] ?? "Nothing open";
    return v_flex().id("github").size_full().min_h(0).overflow_hidden().text_color(t.foreground).text_size(13)
      .when(!bare, (el) => el.rounded(10).bg(t.background).border_1().border_color(t.border))
      .on_key_down((e, cx) => {
        if (e.key === "escape" && this.typing) { this.input.blur(); cx.stop_propagation(); cx.notify(); }
      })
      .child(h_flex().h(bare ? 32 : 42).flex_none().px(14).gap(8).items_center()
        .when(bare, (el) => el.text_size(12.5))
        .when(!bare, (el) => el.border_b(1).border_color(t.border))
        .child((bare ? div().font_medium() : div().font_semibold()).child("GitHub"))
        .child(div().flex_1())
        .child(div().text_size(11).text_color(t.dim).child(status))
        .child(div().id("gh-refresh").size(24).flex().items_center().justify_center().rounded(6)
          .text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
          .tooltip("Refresh").accessibility_label("Refresh")
          .on_click((_e, cx) => this.refresh(cx))
          .child(this.loading
            ? svg("mods/workspace-chrome/spinner.svg").size(13).spin(900)
            : svg("mods/github/refresh.svg").size(13))))
      .child(this.controls(t))
      .when(Boolean(this.ciError) && !this.error, (el) => el.child(div().mx(10).mb(6).p(8).rounded(7).bg(t.raised)
        .text_size(11.5).text_color(t.muted).child(`CI status unavailable: ${this.ciError}`)))
      .when(Boolean(this.error), (el) => el.child(div().mx(10).mb(6).p(8).rounded(7).bg(t.ansi1 + "18")
        .text_size(11.5).text_color(t.ansi1).child(`gh failed: ${this.error}`)))
      .child(div().flex_1().min_h(0).relative().border_t(1).border_color(t.border)
        .child(v_flex().id("gh-list").absolute().inset_0().overflow_y_scroll().p(6).gap(6)
          .children(groups.map((g) => this.section(g, t)))
          .when(!groups.length, (el) => el.child(div().px(8).py(4).text_size(11.5).text_color(t.dim)
            .child(this.loadedAt ? empty : "Loading…"))))
        .child(Scrollbar.vertical("gh-list").absolute().inset_0()));
  }
}
