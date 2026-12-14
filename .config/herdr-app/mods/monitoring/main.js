import { View, div } from "gpui-kit";
import { v_flex, h_flex, Scrollbar } from "gpui-base";
import { exec, theme, props, window, layout, readTextFile, appHome, home, checking } from "herdr";

// Stats for this computer or any server in ~/.ssh/config, read over plain ssh:
// Herdr itself doesn't need to know the server. stats.sh does the reading on the
// machine itself, macOS or Linux.
const SCRIPT_PATH = `${appHome()}/mods/monitoring/stats.sh`;
// Each remote read is an ssh round trip, so nothing faster than 5 s.
const INTERVALS = [5, 10];
const HISTORY = 40;
const LOCAL = ""; // how this computer is stored
// Code hosts are in ssh config for git, not servers to watch.
const NOT_SERVERS = /^(github\.com|gitlab\.com|bitbucket\.org|ssh\.dev\.azure\.com)$/i;
// One shared connection per host, kept a minute: a read every 5 s doesn't redo the handshake.
// BatchMode: never stop to ask for a password; fail instead.
const SSH_OPTS = ["-o", "BatchMode=yes", "-o", "ConnectTimeout=8", "-o", "ControlMaster=auto",
  "-o", "ControlPath=~/.ssh/herdr-monitoring-%C", "-o", "ControlPersist=60"];

// The Host names in ~/.ssh/config that name one server (no wildcards, no code hosts).
async function sshHosts() {
  const text = await readTextFile(`${home()}/.ssh/config`).catch(() => "");
  const hosts = [];
  for (const line of text.split("\n")) {
    const m = /^\s*Host\s+(.+)$/i.exec(line);
    if (!m) continue;
    for (const h of m[1].trim().split(/\s+/)) {
      if (!/[*?!]/.test(h) && !NOT_SERVERS.test(h) && !hosts.includes(h)) hosts.push(h);
    }
  }
  return hosts;
}

// Servers with an AppSignal app: ssh host → organization slug and app id (production).
// The token is in the Keychain as herdr-appsignal-<host>, read on each request and never kept here.
const APPSIGNAL = { vitrine: { org: "glenda-suellen-confeitaria", app: "6aed4097c078999ddcf688f0" } };
const incidentUrl = ({ org, app }, number) => `https://appsignal.com/${org}/sites/${app}/exceptions/incidents/${number}`;
const APPSIGNAL_EVERY = 60; // seconds
const signalQuery = (id) => `{ app(id: "${id}") {
  open: exceptionIncidents(state: OPEN, limit: 10) { number state count exceptionName actionNames namespace lastOccurredAt }
  wip: exceptionIncidents(state: WIP, limit: 10) { number state count exceptionName actionNames namespace lastOccurredAt }
  deployMarkers(limit: 3) { createdAt shortRevision exceptionCount }
  uptimeMonitors { name alerts { resolvedAt } } } }`;

function ago(iso) {
  const s = (Date.now() - Date.parse(iso)) / 1000;
  return s < 3600 ? `${Math.max(1, Math.round(s / 60))}m ago` : s < 86400 ? `${Math.round(s / 3600)}h ago` : `${Math.round(s / 86400)}d ago`;
}

const quote = (s) => `'${s.replace(/'/g, "'\\''")}'`;

function parse(text) {
  const [head, ps = ""] = text.split("\n## ps\n");
  const v = {};
  for (const line of head.split("\n")) {
    const i = line.indexOf("=");
    if (i > 0) v[line.slice(0, i)] = line.slice(i + 1).trim();
  }
  const n = (k) => (v[k] === undefined || v[k] === "" ? NaN : Number(v[k]));
  return {
    os: v.os, host: v.host, chip: v.chip ?? "", cores: n("cores"), uptime: n("uptime"),
    cpu: { user: n("cpu_user"), sys: n("cpu_sys"), load: v.load ?? "" },
    mem: { total: n("mem_total"), used: n("mem_used"), freePct: n("mem_free_pct") },
    swap: n("swap_used"),
    disk: { total: n("disk_total"), used: n("disk_used") },
    batt: Number.isFinite(n("batt_pct")) ? { pct: n("batt_pct"), state: v.batt_state ?? "", left: v.batt_left ?? null, ac: v.batt_ac === "1" } : null,
    net: { rx: n("net_rx"), tx: n("net_tx"), at: Date.now() },
    procs: ps.split("\n").map((l) => {
      const m = /^\s*([\d.]+)\s+(\d+)\s+(.+)$/.exec(l);
      return m ? { cpu: Number(m[1]), rss: Number(m[2]) * 1024, name: m[3].split("/").pop() } : null;
    }).filter(Boolean),
  };
}

const gb = (b) => `${(b / 1024 ** 3).toFixed(1)} GB`;
const rate = (bps) => bps >= 1024 ** 2 ? `${(bps / 1024 ** 2).toFixed(1)} MB/s` : `${(bps / 1024).toFixed(0)} KB/s`;
function duration(secs) {
  const m = Math.floor(secs / 60), d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60);
  return d ? `${d}d ${h}h` : h ? `${h}h ${m % 60}m` : `${m}m`;
}

// The panel is on screen only when the layout's panel column is open on this block.
function shown(node, id) {
  if (!node || node.hidden) return false;
  if (node.id === id) return true;
  if (node.type === "stack") return (node.children ?? []).some((c) => c.id === node.active && shown(c, id));
  return (node.children ?? []).some((c) => shown(c, id));
}

function load(key, fallback) {
  if (checking()) return fallback;
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
}
function save(key, value) {
  if (!checking()) localStorage.setItem(key, JSON.stringify(value));
}

export default class Monitoring extends View {
  init(_props, cx) {
    this.every = INTERVALS.includes(load("every", 5)) ? load("every", 5) : 5;
    this.machine = load("machine", LOCAL);
    this.folded = load("folded", []);
    this.reset();
    this.busy = false; this.lastRead = 0; this.request = 0; this.hosts = [];
    if (checking()) return;
    // Tick each second; read when the chosen interval has passed and the panel is on screen.
    cx.timer.every(1000, (cx) => {
      if (window()?.visible === false) return;
      if (!shown(layout(), props()?.block ?? "monitoring")) return;
      if (Date.now() - this.lastRead >= this.every * 1000) this.read(cx);
      if (APPSIGNAL[this.machine] && Date.now() - this.signalRead >= APPSIGNAL_EVERY * 1000) this.readSignal(cx);
    });
    this.read(cx);
  }

  reset() {
    this.stats = null; this.error = null; this.cpuHistory = []; this.net = null;
    this.signal = null; this.signalError = null; this.signalRead = 0;
  }

  // The machines to offer: this computer, then every server in ~/.ssh/config.
  choices() {
    return [{ id: LOCAL, label: "This computer", state: "ready" },
      ...this.hosts.map((h) => ({ id: h, label: h, state: "ready" }))];
  }

  pickMachine(id, cx) {
    if (id === this.machine) return;
    this.machine = id; save("machine", id);
    this.reset(); this.busy = false; this.lastRead = 0;
    this.read(cx);
  }

  pickEvery(secs, cx) {
    this.every = secs; save("every", secs);
    cx.notify();
  }

  read(cx) {
    if (this.busy) return;
    const request = ++this.request;
    this.busy = true; this.lastRead = Date.now();
    cx.spawn(async (cx) => {
      try {
        // Read the hosts each time, so a server added to ~/.ssh/config shows up by itself.
        this.hosts = await sshHosts();
        // A host removed from ~/.ssh/config falls back to this computer.
        if (!this.choices().some((c) => c.id === this.machine)) { this.machine = LOCAL; this.reset(); }
        const machine = this.machine;
        this.script ??= await readTextFile(SCRIPT_PATH);
        const r = machine
          ? await exec("ssh", [...SSH_OPTS, machine, `sh -c ${quote(this.script)}`], { timeout: 20000 })
          : await exec("sh", ["-c", this.script], { timeout: 20000 });
        if (request !== this.request) return;
        const next = parse(r.stdout);
        if (!next.os) throw new Error((r.stderr || "No stats returned").trim());
        const prev = this.stats?.net;
        if (prev && Number.isFinite(next.net.rx)) {
          const secs = (next.net.at - prev.at) / 1000;
          this.net = { down: Math.max(0, (next.net.rx - prev.rx) / secs), up: Math.max(0, (next.net.tx - prev.tx) / secs) };
        }
        this.stats = next; this.error = null;
        const busy = next.cpu.user + next.cpu.sys;
        if (Number.isFinite(busy)) this.cpuHistory = [...this.cpuHistory, busy].slice(-HISTORY);
      } catch (e) {
        if (request === this.request) this.error = String(e?.message ?? e);
      } finally {
        if (request === this.request) { this.busy = false; cx.notify(); }
      }
    });
  }

  // Open errors, uptime and recent deploys from AppSignal, for servers listed in APPSIGNAL.
  readSignal(cx) {
    const host = this.machine, app = APPSIGNAL[host];
    if (!app || this.signalBusy) return;
    this.signalBusy = true; this.signalRead = Date.now();
    cx.spawn(async (cx) => {
      try {
        const key = await exec("security", ["find-generic-password", "-s", `herdr-appsignal-${host}`, "-w"], { timeout: 10000 });
        const token = key.stdout.trim();
        if (!token) throw new Error(`No Keychain item herdr-appsignal-${host}`);
        const res = await fetch(`https://appsignal.com/graphql?token=${encodeURIComponent(token)}`, {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ query: signalQuery(app.app) }),
        });
        const json = await res.json();
        if (json.errors?.length) throw new Error(json.errors[0].message);
        if (host === this.machine) { this.signal = json.data.app; this.signalError = null; }
      } catch (e) {
        if (host === this.machine) this.signalError = String(e?.message ?? e);
      } finally {
        this.signalBusy = false; cx.notify();
      }
    });
  }

  signalCard(t) {
    const a = this.signal;
    const failed = this.signalError && div().text_size(11).text_color(t.ansi1).child(this.signalError);
    if (!a) return this.card("AppSignal", "", t, failed || this.detail("Reading…", t));
    // Unresolved errors: open (red) and work in progress (amber), most recent first.
    const open = [...(a.open ?? []), ...(a.wip ?? [])]
      .sort((x, y) => Date.parse(y.lastOccurredAt) - Date.parse(x.lastOccurredAt));
    const color = (i) => (i.state === "OPEN" ? t.ansi1 : t.blocked);
    const site = APPSIGNAL[this.machine];
    const count = open.length
      ? div().text_color(a.open?.length ? t.ansi1 : t.blocked).child(`${open.length} error${open.length > 1 ? "s" : ""}`)
      : "no open errors";
    return this.card("AppSignal", count, t,
      ...(failed ? [failed] : []),
      // Each error opens its incident on appsignal.com.
      ...open.map((i) => v_flex().id(`incident-${i.number}`).gap(1).cursor_pointer()
        .tooltip("Open in AppSignal")
        .on_click(() => { exec("open", [incidentUrl(site, i.number)]); })
        .child(h_flex().gap(8).items_center().text_size(11.5)
          .child(div().flex_1().min_w(0).truncate().text_color(color(i)).hover((s) => s.underline())
            .child(`#${i.number} ${i.exceptionName}`))
          .child(div().px(5).rounded(4).border_1().border_color(color(i)).text_size(9.5).text_color(color(i))
            .child(i.state === "WIP" ? "wip" : i.state.toLowerCase()))
          .child(div().text_color(t.muted).child(`${i.count}×`)))
        .child(this.detail(`${i.actionNames?.[0] ?? i.namespace} · ${ago(i.lastOccurredAt)}`, t))),
      ...(a.uptimeMonitors ?? []).map((m) => {
        const down = m.alerts.some((x) => !x.resolvedAt);
        return h_flex().gap(6).items_center().text_size(11)
          .child(div().size(7).rounded(4).flex_none().bg(down ? t.ansi1 : t.ansi2))
          .child(div().text_color(t.muted).child(`${m.name} ${down ? "down" : "up"}`));
      }),
      ...(a.deployMarkers ?? []).map((d) =>
        this.detail(`deploy ${d.shortRevision} · ${ago(d.createdAt)} · ${d.exceptionCount} error${d.exceptionCount === 1 ? "" : "s"}`, t)));
  }

  bar(fraction, color, t) {
    const f = Math.max(0, Math.min(1, fraction || 0));
    return div().h(6).w_full().rounded(3).bg(t.raised).overflow_hidden()
      .child(div().h_full().rounded(3).bg(color).w(`${(f * 100).toFixed(1)}%`));
  }

  // Green under 60%, amber under 85%, red above.
  level(fraction, t) { return fraction < 0.6 ? t.ansi2 : fraction < 0.85 ? t.blocked : t.ansi1; }

  // Click a card's title row to fold it to that row; folds are kept per card title.
  card(title, value, t, ...rest) {
    const folded = this.folded.includes(title);
    return v_flex().flex_none().p(10).gap(6).rounded(8).border_1().border_color(t.border)
      .child(h_flex().id(`card-${title}`).items_center().gap(6).text_size(11.5).cursor_pointer()
        .on_click((_e, cx) => {
          this.folded = folded ? this.folded.filter((x) => x !== title) : [...this.folded, title];
          save("folded", this.folded); cx.notify();
        })
        .child(div().w(8).text_size(9).text_color(t.dim).child(folded ? "▸" : "▾"))
        .child(div().text_color(t.muted).child(title)).child(div().flex_1())
        .child(div().font_medium().text_color(t.foreground).child(value)))
      .when(!folded, (el) => el.children(rest));
  }

  detail(text, t) { return div().text_size(11).text_color(t.dim).child(text); }

  spark(t) {
    const h = 28;
    return h_flex().h(h).gap(1).items_end().children(
      Array.from({ length: HISTORY }, (_, i) => {
        const v = this.cpuHistory[i - (HISTORY - this.cpuHistory.length)];
        return div().flex_1().rounded(1).bg(v === undefined ? t.raised : this.level(v / 100, t))
          .h(v === undefined ? 1 : Math.max(1, (v / 100) * h));
      }));
  }

  chip(id, label, on, t, onClick, { disabled = false, tooltip = null } = {}) {
    return div().id(id).px(8).h(22).flex().items_center().rounded(6).text_size(11.5)
      .when(on, (el) => el.bg(t.selected).text_color(t.foreground).font_medium())
      .when(!on, (el) => el.text_color(disabled ? t.dim : t.muted))
      .when(!on && !disabled, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground)))
      .when(Boolean(tooltip), (el) => el.tooltip(tooltip))
      .on_click((_e, cx) => { if (!disabled) onClick(cx); })
      .child(label);
  }

  cards(s, t) {
    const mac = s.os === "Darwin";
    const cpu = (s.cpu.user + s.cpu.sys) / 100, mem = s.mem.used / s.mem.total, disk = s.disk.used / s.disk.total;
    // macOS reports memory pressure; Linux, how much is still available.
    const memLevel = mac ? 1 - s.mem.freePct / 100 : mem;
    const memNote = mac ? `pressure ${Math.round(memLevel * 100)}%` : `${Math.round(s.mem.freePct)}% available`;
    const out = [
      this.card("CPU", `${Math.round(cpu * 100)}%`, t, this.spark(t),
        this.detail(`user ${s.cpu.user.toFixed(0)}% · system ${s.cpu.sys.toFixed(0)}% · load ${s.cpu.load}`, t)),
      this.card("Memory", `${gb(s.mem.used)} / ${gb(s.mem.total)}`, t, this.bar(mem, this.level(memLevel, t), t),
        this.detail(`${memNote} · swap ${s.swap > 0 ? gb(s.swap) : "none"}`, t)),
      this.card("Disk", `${gb(s.disk.used)} / ${gb(s.disk.total)}`, t, this.bar(disk, this.level(disk, t), t),
        this.detail(`${gb(s.disk.total - s.disk.used)} free`, t)),
      this.card("Network", this.net ? `↓ ${rate(this.net.down)}  ↑ ${rate(this.net.up)}` : "…", t),
    ];
    if (s.batt) {
      const b = s.batt;
      out.push(this.card("Battery", `${b.pct}%`, t, this.bar(b.pct / 100, b.pct > 20 ? t.ansi2 : t.ansi1, t),
        this.detail([b.state, b.left && !b.ac ? `${b.left} left` : b.left ? `${b.left} to full` : null].filter(Boolean).join(" · "), t)));
    }
    out.push(this.card("Top processes", "", t, ...s.procs.map((p) =>
      h_flex().gap(8).text_size(11.5)
        .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(p.name))
        .child(div().w(52).text_right().text_color(t.muted).child(`${p.cpu.toFixed(1)}%`))
        .child(div().w(64).text_right().text_color(t.dim).child(gb(p.rss))))));
    return out;
  }

  render(cx) {
    const t = theme(), bare = props()?.bare === true, s = this.stats;
    const choices = this.choices();
    const current = choices.find((c) => c.id === this.machine) ?? choices[0];

    const head = h_flex().h(bare ? 32 : 42).flex_none().px(14).gap(4).items_center()
      .when(bare, (el) => el.text_size(12.5))
      .when(!bare, (el) => el.border_b(1).border_color(t.border))
      .child((bare ? div().font_medium() : div().font_semibold()).child("Monitoring"))
      .child(div().flex_1())
      .child(div().text_size(11).text_color(t.dim).mr(2).child("every"))
      .children(INTERVALS.map((secs) => this.chip(`every-${secs}`, `${secs}s`, this.every === secs, t, (cx) => this.pickEvery(secs, cx))));

    const dot = (c) => div().size(7).rounded(4).flex_none()
      // Only the shown machine has a known state: green after a good read, red after a failed one.
      .bg(c.id !== current.id ? t.dim : this.error ? t.ansi1 : this.stats ? t.ansi2 : t.blocked);
    const machineRow = h_flex().id("machine-select").flex_none().mx(10).mb(6).h(28).px(8).gap(8).items_center()
      .rounded(7).border_1().border_color(this.menuOpen ? t.accent : t.border).cursor_pointer().hover((s) => s.bg(t.hover))
      // A press here also counts as "outside" the open menu, which closes it first: don't reopen it.
      .on_click((_e, cx) => { if (Date.now() - (this.menuClosedAt ?? 0) > 400) this.menuOpen = !this.menuOpen; cx.notify(); })
      .child(dot(current))
      .child(div().flex_1().min_w(0).truncate().text_size(12).child(current.label))
      .child(div().text_size(10).text_color(t.dim).child(this.menuOpen ? "▴" : "▾"));

    // Painted last, over the cards, right under the select.
    const menuTop = (bare ? 32 : 42) + 30;
    const menu = v_flex().id("machine-menu").absolute().top(menuTop).left(10).right(10).p(4).gap(1)
      .rounded(8).border_1().border_color(t.border).bg(t.popover).shadow_lg()
      .on_mouse_down_out((_e, cx) => { this.menuOpen = false; this.menuClosedAt = Date.now(); cx.notify(); })
      .children(choices.map((c) => {
        const off = c.state === "unavailable";
        return h_flex().id(`machine-${c.id || "local"}`).h(28).px(8).gap(8).items_center().rounded(6).text_size(12)
          .when(c.id === current.id, (el) => el.bg(t.selected))
          .text_color(off ? t.dim : t.foreground)
          .when(!off, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)))
          .on_click((_e, cx) => { if (off) return; this.menuOpen = false; this.pickMachine(c.id, cx); cx.notify(); })
          .child(dot(c))
          .child(div().flex_1().min_w(0).truncate().child(c.label))
          .when(off, (el) => el.child(div().text_size(10.5).text_color(t.dim).child("can't be reached")));
      }));

    // Two lines that wrap, so long CPU names stay readable.
    const info = s && v_flex().flex_none().px(14).pb(8).gap(1).text_size(11).text_color(t.dim)
      .child(div().child([s.host, Number.isFinite(s.uptime) && `up ${duration(s.uptime)}`].filter(Boolean).join(" · ")))
      .when(Boolean(s.chip), (el) => el.child(div().child(`${s.chip} · ${s.cores} cores`)));

    let body;
    if (current.state === "unavailable") body = [this.detail(`${current.label} can't be reached right now.`, t)];
    else if (!s) body = [div().p(4).text_size(11.5).text_color(this.error ? t.ansi1 : t.dim).child(this.error ?? "Reading…")];
    else body = [
      ...(this.error ? [div().text_size(11).text_color(t.ansi1).child(`Last read failed: ${this.error}`)] : []),
      ...(APPSIGNAL[this.machine] ? [this.signalCard(t)] : []),
      ...this.cards(s, t),
    ];

    return v_flex().id("monitoring").relative().size_full().min_h(0).overflow_hidden().text_color(t.foreground).text_size(13)
      .when(!bare, (el) => el.rounded(10).bg(t.background).border_1().border_color(t.border))
      .child(head)
      .child(machineRow)
      .when(Boolean(info), (el) => el.child(info))
      .child(div().flex_1().min_h(0).relative().border_t(1).border_color(t.border)
        .child(v_flex().id("monitoring-list").absolute().inset_0().overflow_y_scroll().p(10).gap(8).children(body))
        .child(Scrollbar.vertical("monitoring-list").absolute().inset_0()))
      .when(Boolean(this.menuOpen), (el) => el.child(menu));
  }
}
