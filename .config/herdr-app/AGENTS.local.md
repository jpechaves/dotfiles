# Local setup notes

- Layout in use: `my-herdr` (clone of `main`). It uses `my-sheet-tabs` (clone of
  `sheet-tabs`) instead of `sheet-tabs`, plus the panels `github` and `monitoring` in `panel-body`.
- `mods/github`: lists open issues assigned to a GitHub user and open PRs assigned to
  or authored by them, grouped by repo, with CI status, via `gh search` and
  `gh api graphql` (needs `gh` logged in). The user (default `jpechaves`), the
  All/PRs/Review/Issues filter and collapsed repos are typed/picked in the panel and kept
  in the mod's localStorage. Refreshes every 5 min while the window is
  visible, or with its refresh button. Clicking a row opens it in the browser.
  PRs to review are badged to review / new commits / reviewed, by comparing the user's last
  review or comment with the last commit's date; the Review tab sorts by that inside each repo.
  Each row's Fix (issue) or Review (PR) button lists the installed agents. `work.js` finds the
  clone in ~/Workspace by its origin, makes a worktree in ~/.herdr/worktrees/<repo>/ and starts
  the agent there in a new space. The prompts with the usual rules are at the top of `work.js`.
- `my-sheet-tabs` changes vs. the original: always adds "github" to the enabled
  panels and draws GitHub and Monitoring buttons after Changes.
- `mods/auto-title`: third-party mod from github.com/kryptamine/herdr-auto-title (mod/,
  commit 4126252, release 0.26.0). Popup only (`cmd-alt-t`, added to keys.json); its
  Install button downloads the `herdr-auto-title` binary from GitHub releases and
  registers a launchd login service. Remove with `<copy> desktop uninstall`
  (copy: ~/Library/Application Support/herdr-auto-title/bin/herdr-auto-title).
- `mods/monitoring`: "Monitoring" panel (4th in `panel-body`, button in `my-sheet-tabs`).
  `stats.sh` (macOS + Linux, read-only) runs locally, or on a server over plain `ssh`
  (BatchMode, shared ControlMaster connection at ~/.ssh/herdr-monitoring-%C). Servers are
  the single-host `Host` entries in ~/.ssh/config (code hosts skipped). Interval 5/10 s
  and the chosen machine are kept in localStorage; reads only while the panel is open.
  Cards fold by clicking their title (kept in localStorage). For hosts in `APPSIGNAL`
  (vitrine), an AppSignal card lists open/WIP errors (each links to its incident),
  uptime monitors and the last 3 deploys, every 60 s, via GraphQL. The personal API
  token is in the macOS Keychain as `herdr-appsignal-<host>`; never write it to a file.
- vitrine (VPS, `ssh vitrine`) is deliberately NOT a Herdr machine: it was removed
  (2026-12-09) along with herdr-core, its service and root linger on the server. Don't
  `hc machine add` it; Monitoring reaches it over ssh.
