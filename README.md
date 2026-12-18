# herdr-layouts

My custom [Herdr](https://herdr.dev) app layouts and the mods they use, shared across
Windows 11, Debian 13 and Omarchy.

## What is synced

`manifest.txt` lists the synced paths, relative to the Herdr home folder:

| OS | Herdr home |
|---|---|
| Windows | `%USERPROFILE%\.config\herdr-app` |
| Debian / Omarchy | `~/.config/herdr-app` |

A layout is `layouts/<name>.json`, optionally with a `layouts/<name>.svg` preview and the
`mods/<name>/` folders it references. Herdr's own shipped layouts and mods (`main`,
`terminals`, `win98`, `spaces`, `tabs`, ...) are rewritten by the app on every start and are
never synced. Machine state (`layouts/.state/`, `view.json`, `shared.json`, `settings.json`)
is not synced either. The app-generated `gpui-kit.d.ts` and `jsconfig.json` inside mods are
skipped.

Herdr watches these files, so imported layouts appear within a second, with no restart.
Switch layouts with `ctrl-shift-l`.

## Import (repo -> this machine)

### Windows 11 (PowerShell 7)

```powershell
git clone https://github.com/fboucher/herdr-layouts D:\dev\gh\herdr-layouts   # first time
cd D:\dev\gh\herdr-layouts
git pull
pwsh -NoProfile -File .\sync.ps1 pull
```

### Debian 13

```bash
sudo apt install -y git gh                      # first time
gh auth login                                   # first time, if the repo is private
gh repo clone fboucher/herdr-layouts ~/dev/herdr-layouts   # first time
cd ~/dev/herdr-layouts
git pull
chmod +x sync.sh && ./sync.sh pull
```

### Omarchy 4.5

`git` and `gh` are already installed.

```bash
gh auth login                                   # first time, if the repo is private
gh repo clone fboucher/herdr-layouts ~/dev/herdr-layouts   # first time
cd ~/dev/herdr-layouts
git pull
chmod +x sync.sh && ./sync.sh pull
```

## Export (this machine -> repo)

First add the layout to `manifest.txt`: its `layouts/<name>.json`, the `.svg` if any, and
each mod it uses. Find the mods with:

```bash
grep -o '"mod": *"[^"]*"' ~/.config/herdr-app/layouts/<name>.json
```

Ignore shipped mods such as `spaces`, `agents`, `tabs`, `pane` and `workspace-chrome`.
Then push.

### Windows 11

```powershell
cd D:\dev\gh\herdr-layouts
pwsh -NoProfile -File .\sync.ps1 push
git add -A; git commit -m "Update layouts"; git push
```

### Debian 13 / Omarchy 4.5

```bash
cd ~/dev/herdr-layouts
./sync.sh push
git add -A && git commit -m "Update layouts" && git push
```

## Notes

- `pull` and `push` ask once per layout: its `.json`, `.svg` and the mod folder with the same
  name are grouped. Enter or `y` copies, `n` skips, `a` copies this one and all the rest,
  `q` quits. Layouts that are already identical are skipped. A mod whose name differs from
  its layout gets its own prompt.
- `pull` and `push` overwrite files with the same name on the receiving side. They never
  delete, so remove retired layouts and mods by hand on each machine.
- To start from a shipped layout, clone it first, then add the clone to the manifest:
  `herdr-app do layout.clone '{"name":"main","as":"my-layout"}'`
- Layouts that contain absolute paths may need small per-OS edits. Use separate files
  such as `win-*.json` and `linux-*.json` if so.
