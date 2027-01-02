# NcduWin

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Rust](https://img.shields.io/badge/Rust-stable-orange.svg)](https://www.rust-lang.org)
[![Tauri](https://img.shields.io/badge/Tauri-2-24C8DB.svg)](https://tauri.app)
[![React](https://img.shields.io/badge/React-19-61DAFB.svg)](https://react.dev)
[![Platform: Windows](https://img.shields.io/badge/platform-windows-lightgrey.svg)](#运行环境)
[![Version](https://img.shields.io/badge/version-3.0.3-blue.svg)](#)

**[English](README_EN.md)** | **[中文](README.md)**

> 为 Windows 打造的现代磁盘空间分析与管理工具，灵感来自 Linux 的 [`ncdu`](https://dev.yorhel.nl/ncdu)。

NcduWin 用 Rust 直接读取 NTFS 文件索引，配合 React 19 + Tauri 2 的清爽界面，把「看清磁盘、搜到文件、安全清理、迁移空间」收进一个窗口。提供安装版与便携版，内置简体中文、English、日本語、한국어。

---

## ✨ 核心能力

- **磁盘总览** — 打开即见各磁盘容量、索引状态、文件类型分布、空间占用排行与清理建议。
- **极速空间分析** — 直读 NTFS MFT，大容量磁盘也能快速完成；文件列表与矩形树图联动，快速定位空间占用。
- **全盘搜索** — Everything 风格即时搜索，支持 `ext:`、`size:`、`path:`、`dm:` 过滤与 `*` 通配、`|` 或、`!` 非语法，附带搜索历史与书签。
- **空间变化** — 按磁盘保存空间快照，对比任意两个时间点，看清目录与文件类型的增减涨落。
- **智能清理** — 临时文件、大文件、重复文件一次体检；S/A/B/C/D 五级安全分级，支持移入回收站或永久删除，删除前二次确认。
- **空间迁移** — 12 个系统文件夹与软件数据目录可整体搬到其他盘，原位置自动建立目录联接，软件照常使用，随时可还原。
- **系统维护** — Windows 更新开关与防篡改修复、断网急救、DNS 与商店缓存清理，全程后台静默执行。
- **AI 助手** — 把文件、目录或清理项交给 AI 解释用途与风险；兼容 OpenAI 风格接口，密钥保存在 Windows 凭据管理器。
- **界面与体验** — 6 种界面风格，浅色 / 深色 / 自定义配色，中 / 英 / 日 / 韩四语随时切换；后台任务中心、完整操作日志与自动更新提示。

---

## 🌐 界面与语言

- **6 种界面风格** — 初见、幕帘、册页、夜阑、卷轴、卡谱，各有独立的导航与版式。
- **主题配色** — 浅色 / 深色 / 自定义主色，可跟随系统。
- **四语界面** — 简体中文、English、日本語、한국어，切换后自动记忆。

---

## 📸 截图

| 磁盘总览 | 空间分析 |
|---|---|
| ![磁盘总览](docs/screenshots/overview.png) | ![空间分析](docs/screenshots/treeMap.png) |

| 智能清理 | 大文件 |
|---|---|
| ![智能清理](docs/screenshots/cleanup.png) | ![大文件](docs/screenshots/largeFile.png) |

| 重复文件 | 全盘搜索 |
|---|---|
| ![重复文件](docs/screenshots/duplicateFile.png) | ![全盘搜索](docs/screenshots/everything.png) |

| 系统维护 | 系统文件夹迁移 |
|---|---|
| ![系统维护](docs/screenshots/system.png) | ![系统文件夹迁移](docs/screenshots/systemMenu.png) |

| 软件数据目录迁移 | AI 助手 |
|---|---|
| ![软件数据目录迁移](docs/screenshots/userMenu.png) | ![AI 助手](docs/screenshots/ai.png) |

---

## 🚀 快速开始

### 下载安装

1. 前往 [Releases](../../releases) 页面。
2. 下载安装包 `NcduWin_3.0.3_x64-setup.exe`，或便携包 `NcduWin_3.0.3_x64-portable.zip`。
3. 安装包按提示完成安装；便携包解压到任意目录后直接运行 `NcduWin.exe`，无需安装。

### 运行环境

- Windows 10（1803 及以上）或 Windows 11，64 位。
- Microsoft Edge WebView2 运行时（Windows 11 与新版 Windows 10 已自带，缺失时安装包可在线引导安装）。

### 从源码构建

**环境要求：**

- Windows 10/11 64 位
- [Node.js](https://nodejs.org/) 20.19+ 或 22.12+（Vite 7 要求）
- [Rust](https://www.rust-lang.org/tools/install) stable，MSVC 工具链（最低 1.77.2）
- [Visual Studio 2022](https://visualstudio.microsoft.com/) 或 Build Tools，勾选「使用 C++ 的桌面开发」与 Windows SDK

```bash
git clone https://github.com/xiaodingfeng/ncdu-win-qt.git
cd ncdu-win-qt
npm install
npm run tauri dev      # 开发模式（前端热更新 + Rust 后端）
npm run tauri build    # 生成安装包与可执行文件
```

也可以直接双击根目录的 `package.bat` 一键打包，产物位于：

- 安装包：`src-tauri/target/release/bundle/nsis/NcduWin_3.0.3_x64-setup.exe`
- 便携包：`src-tauri/target/release/bundle/portable/NcduWin_3.0.3_x64-portable.zip`

### 版本与发布配置

`src-tauri/app-config.json` 是唯一的发布配置入口，包含版本号、产品名、主页、下载地址模板、更新检查地址与 AI 接口地址。执行 `package.bat` 时会自动把版本号同步到 `src-tauri/tauri.conf.json`、`package.json` 与 `src-tauri/Cargo.toml`，保证全链路版本一致。

---

## 📁 项目结构

```
ncdu-win-qt/
├── src/                    # React 前端（页面、组件、i18n、后端命令封装）
├── src-tauri/              # Rust 后端（扫描 / 清理 / 迁移 / 系统维护 / AI）
│   ├── app-config.json     # 发布配置（版本 / 下载 / 更新 / AI 地址）
│   └── tauri.conf.json
├── scripts/build-release.ps1  # 构建 + 安装包 + 便携包
├── docs/                   # 官网与截图
├── package.bat             # 一键打包入口
├── README.md
└── README_EN.md
```

---

## ⌨️ 键盘快捷键

| 快捷键 | 操作 |
|---|---|
| `Ctrl+O` | 打开文件夹… |
| `F5` | 重新扫描当前目录 |
| `Backspace` | 返回上级目录 |
| `Enter` | 打开选中的文件夹 |
| `Delete` | 将选中项移至回收站 |
| `Shift+Delete` | 永久删除选中项 |
| `Ctrl+F` | 聚焦搜索框 |
| `Ctrl+Shift+F` | 打开全盘搜索 |
| `Esc` | 清除搜索 / 清除选择 |

---

## 🔐 数据与隐私

| 内容 | 位置 |
|---|---|
| 设置文件 | `%APPDATA%\cn.fengzhengx.ncduwin\settings.json` |
| 日志文件 | `%LOCALAPPDATA%\cn.fengzhengx.ncduwin\logs\ncduwin.log`（单文件 2MB，保留最近 5 个） |
| 迁移日志 | `%APPDATA%\cn.fengzhengx.ncduwin\move-journal.json` |
| AI API Key | Windows 凭据管理器，服务名 `NcduWin` |

删除上述目录即可完全清除本软件产生的本地数据。

---

## 📝 许可证

MIT © NcduWin Contributors。详见 [LICENSE](LICENSE)。

本项目灵感来自 Yoran Heling 的 [`ncdu`](https://dev.yorhel.nl/ncdu)，并使用 Bruls、Houtman 和 van Wijk（2000）的矩形树图算法。所有商标归各自所有者所有。
