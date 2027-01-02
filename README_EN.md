# NcduWin

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Rust](https://img.shields.io/badge/Rust-stable-orange.svg)](https://www.rust-lang.org)
[![Tauri](https://img.shields.io/badge/Tauri-2-24C8DB.svg)](https://tauri.app)
[![React](https://img.shields.io/badge/React-19-61DAFB.svg)](https://react.dev)
[![Platform: Windows](https://img.shields.io/badge/platform-windows-lightgrey.svg)](#requirements)
[![Version](https://img.shields.io/badge/version-3.0.3-blue.svg)](#)

**[English](README_EN.md)** | **[中文](README.md)**

> A modern disk space analyzer and manager for Windows, inspired by Linux [`ncdu`](https://dev.yorhel.nl/ncdu).

NcduWin reads the NTFS file index directly in Rust, paired with a clean React 19 + Tauri 2 interface that puts disk insight, instant search, safe cleanup and space relocation in one window. Ships as an installer or a portable package, with 简体中文, English, 日本語 and 한국어 built in.

---

## ✨ Highlights

- **Disk overview** — Capacity, index status, file-type distribution, top folders and cleanup suggestions, right on launch.
- **Fast space analysis** — Reads the NTFS MFT directly for quick completion even on large drives; a file list and treemap work together to locate space usage.
- **Whole-disk search** — Everything-style instant search with `ext:`, `size:`, `path:` and `dm:` filters, `*` wildcards, `|` OR and `!` NOT syntax, plus history and bookmarks.
- **Space changes** — Save per-disk space snapshots and compare any two points in time to see how folders and file types grew or shrank.
- **Smart cleanup** — One checkup covers temp files, large files and duplicates; S/A/B/C/D safety levels, Recycle Bin or permanent delete, always with a second confirmation.
- **Space relocation** — Move 12 system folders and app data folders to another disk; a junction stays behind so software keeps working, and everything can be restored.
- **System maintenance** — Windows Update toggle with tamper repair, network first aid, DNS and Store cache cleanup, all running silently in the background.
- **AI assistant** — Ask the AI to explain a file, folder or cleanup item and its risk; works with OpenAI-style endpoints, with the key kept in Windows Credential Manager.
- **Interface** — Six interface styles, light / dark / custom palettes, and instant switching between Chinese, English, Japanese and Korean; a background task center, full operation logs and update prompts.

---

## 🌐 Interface and languages

- **Six interface styles** — Classic, Curtain, Tabs, Console, Pager and Deck, each with its own navigation and layout.
- **Theme palettes** — light, dark or a custom accent color, optionally following the system theme.
- **Four UI languages** — 简体中文, English, 日本語 and 한국어, remembered after switching.

---

## 📸 Screenshots

| Disk overview | Space analysis |
|---|---|
| ![Disk overview](docs/screenshots/overview.png) | ![Space analysis](docs/screenshots/treeMap.png) |

| Smart cleanup | Large files |
|---|---|
| ![Smart cleanup](docs/screenshots/cleanup.png) | ![Large files](docs/screenshots/largeFile.png) |

| Duplicate files | Global search |
|---|---|
| ![Duplicate files](docs/screenshots/duplicateFile.png) | ![Global search](docs/screenshots/everything.png) |

| System maintenance | System folder relocation |
|---|---|
| ![System maintenance](docs/screenshots/system.png) | ![System folder relocation](docs/screenshots/systemMenu.png) |

| App data relocation | AI assistant |
|---|---|
| ![App data relocation](docs/screenshots/userMenu.png) | ![AI assistant](docs/screenshots/ai.png) |

---

## 🚀 Quick start

### Download the release

1. Go to the [Releases](../../releases) page.
2. Download `NcduWin_3.0.3_x64-setup.exe` or the portable `NcduWin_3.0.3_x64-portable.zip`.
3. Run the installer and follow the prompts, or unzip the portable package and run `NcduWin.exe` — no installation required.

### Requirements

- Windows 10 (1803 or later) or Windows 11, 64-bit.
- Microsoft Edge WebView2 Runtime (included in Windows 11 and recent Windows 10; the installer can bootstrap it when missing).

### Build from source

**Requirements:**

- Windows 10/11 64-bit
- [Node.js](https://nodejs.org/) 20.19+ or 22.12+ (required by Vite 7)
- [Rust](https://www.rust-lang.org/tools/install) stable with the MSVC toolchain (minimum 1.77.2)
- [Visual Studio 2022](https://visualstudio.microsoft.com/) or Build Tools with "Desktop development with C++" and the Windows SDK

```bash
git clone https://github.com/xiaodingfeng/ncdu-win-qt.git
cd ncdu-win-qt
npm install
npm run tauri dev      # dev mode (frontend HMR + Rust backend)
npm run tauri build    # build installer and executable
```

You can also double-click `package.bat` in the repository root to package everything in one step. Outputs:

- Installer: `src-tauri/target/release/bundle/nsis/NcduWin_3.0.3_x64-setup.exe`
- Portable: `src-tauri/target/release/bundle/portable/NcduWin_3.0.3_x64-portable.zip`

### Version and release configuration

`src-tauri/app-config.json` is the single entry point for release settings: version, product name, homepage, download URL template, update check URL and AI endpoints. Running `package.bat` syncs the version into `src-tauri/tauri.conf.json`, `package.json` and `src-tauri/Cargo.toml`, keeping the whole chain consistent.

---

## 📁 Project layout

```
ncdu-win-qt/
├── src/                    # React frontend (pages, components, i18n, command wrappers)
├── src-tauri/              # Rust backend (scan / cleanup / move / system / AI)
│   ├── app-config.json     # Release config (version / download / update / AI)
│   └── tauri.conf.json
├── scripts/build-release.ps1  # Build + installer + portable package
├── docs/                   # Website and screenshots
├── package.bat             # One-click packaging entry
├── README.md
└── README_EN.md
```

---

## ⌨️ Keyboard shortcuts

| Shortcut | Action |
|---|---|
| `Ctrl+O` | Open folder… |
| `F5` | Re-scan the current folder |
| `Backspace` | Go to the parent folder |
| `Enter` | Open the selected folder |
| `Delete` | Move selection to Recycle Bin |
| `Shift+Delete` | Delete selection permanently |
| `Ctrl+F` | Focus the search box |
| `Ctrl+Shift+F` | Open global search |
| `Esc` | Clear search / clear selection |

---

## 🔐 Data and privacy

| Item | Location |
|---|---|
| Settings | `%APPDATA%\cn.fengzhengx.ncduwin\settings.json` |
| Log file | `%LOCALAPPDATA%\cn.fengzhengx.ncduwin\logs\ncduwin.log` (2MB per file, 5 most recent kept) |
| Move journal | `%APPDATA%\cn.fengzhengx.ncduwin\move-journal.json` |
| AI API key | Windows Credential Manager, service name `NcduWin` |

Deleting these locations removes all local data produced by this app.

---

## 📝 License

MIT © NcduWin Contributors. See [LICENSE](LICENSE).

This project is inspired by [`ncdu`](https://dev.yorhel.nl/ncdu) by Yoran Heling and uses the squarified treemap algorithm by Bruls, Houtman & van Wijk (2000). All trademarks belong to their respective owners.
