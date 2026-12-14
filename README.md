# dotfiles

My macOS setup: shell, editors, coding agents and the [Herdr](https://herdr.dev) app.

The repo mirrors the home folder: a file at `path/in/repo` belongs at `~/path/in/repo`.
There is no install script. Copy what you need into place.

## Structure

```
.
├── .zshrc                      zsh: oh-my-zsh, antidote plugins, mise, editor, aliases
├── .zprofile                   Homebrew environment (brew shellenv)
├── .zsh_plugins.txt            antidote plugin list (completions, autosuggestions, syntax highlighting)
├── .vimrc                      Vim
├── LSP.sublime-settings        Sublime Text LSP (ruby-lsp)
├── Preferences.sublime-settings Sublime Text preferences
├── .claude/
│   ├── settings.json           Claude Code: permissions mode, status line, plugins
│   └── statusline.sh           status line: model | folder | branch | context | usage limits
└── .config/
    ├── mise/config.toml        tool versions (node, ruby)
    ├── opencode/               OpenCode CLI preferences
    └── herdr-app/              Herdr app (see below)
```

The Sublime Text files are the exception to the mirror rule: they go in
`~/Library/Application Support/Sublime Text/Packages/User/`.

## Shell

- **Needs:** Homebrew, [oh-my-zsh](https://ohmyz.sh), [antidote](https://antidote.sh)
  (`brew install antidote`) and [mise](https://mise.jdx.dev).
- `.zprofile` loads Homebrew; `.zshrc` loads antidote first (so its completions are in
  place before oh-my-zsh runs `compinit`), then oh-my-zsh, then mise.
- `$EDITOR` is `vim` over SSH, otherwise `cot -w`.

## Herdr

Only my own files are here. Herdr writes the rest of `~/.config/herdr-app` itself.

```
.config/herdr-app/
├── keys.json                   key bindings (adds cmd-alt-t for Auto Title)
├── settings.json               zoom, sounds, terminal options
├── AGENTS.local.md             notes on this setup for agents editing Herdr (read with Herdr's AGENTS.md)
├── layouts/my-herdr.json       my layout: a copy of Herdr's `main` with two extra panels
└── mods/
    ├── my-sheet-tabs/          copy of Herdr's tab bar, with GitHub and Monitoring buttons
    ├── github/                 panel: issues and PRs (assigned, authored, to review) by repo, with CI status
    ├── monitoring/             panel: CPU, memory, disk, network, battery and top processes
    │                           for this Mac or any server in ~/.ssh/config, over plain ssh,
    │                           plus AppSignal errors, uptime and deploys for vitrine
    └── auto-title/             names tabs from what they're doing
                                (third-party, MIT: github.com/kryptamine/herdr-auto-title)
```

- **Needs:** `gh` logged in (GitHub panel) and SSH access to servers (Monitoring).
  The AppSignal card needs a personal API token in the Keychain:
  `security add-generic-password -a "$USER" -s herdr-appsignal-vitrine -w`
- **To use:** copy the files into `~/.config/herdr-app`. Herdr loads them within a second,
  then switch to the layout with `ctrl-shift-l` (or `herdr-app do layout.switch '{"name":"my-herdr"}'`).
- **Auto Title** needs its background program: press `cmd-alt-t` and click Install.
- `my-herdr` and `my-sheet-tabs` are copies of Herdr's own layout and tab bar, so Herdr
  updates don't reach them. They were copied from Herdr 0.1.21.
- Left out on purpose: Herdr's generated files (`AGENTS.md`, `*.d.ts`, `jsconfig.json`),
  its own layouts and mods, and window/state files.

## Not in this repo

Anything with secrets or personal details: `~/.gitconfig` (email), the `gh` login,
OpenCode's `service.json`, and `~/.ssh`.
