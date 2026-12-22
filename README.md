# One NAS

**简体中文** | [English](README.en.md)

你是否还在为自己组装的nas没有成品nas的统一app而烦恼，你是否因为在nas里面装了无数第三方服务后需要下载一堆app而困扰。有些官方应用大而笨重，各个应用都有重复的媒体播放库，有些甚至只有网页端。
本项目是个入坑nas时候不小心选择了unraid，又错过了fnOS的小白对着各种成品nas的app陷入沉思的时候，心血来潮在vibe coding的大潮之下手搓的聚合nas服务，将常见开源服务统一打包进一个app，让使用无官方app的nas或者都是第三方服务的nas可以享受80%原始app的体验。
欢迎大家试用，也欢迎大家往里面补充新的服务页面。
所有代码均为ai手搓，也欢迎有能力的同学随时优化提升，完全开源，注明原作者（@六分仪）即可。

---

**直接下载试用**：[Releases 页面](https://github.com/yangjian1412/OneNAS/releases/latest) 的 `app-release.apk`（约 40 MB，arm64-v8a，Android 7.0+）。已装过旧版的直接覆盖安装即可（release 复用 debug 签名）。

## 目录

- [截图](#截图)
- [功能](#功能)
  - [文件管理（三后端）](#文件管理三后端)
  - [顶栏服务栏](#顶栏服务栏)
  - [NAS 系统管理](#nas-系统管理unraid--portainer)
  - [媒体与阅读服务](#媒体与阅读服务)
  - [投屏到电视](#投屏到电视原生-ssdp--upnp)
  - [下载任务管理](#下载任务管理)
  - [主题与配置](#主题与配置)
- [支持的后端服务](#支持的后端服务)
- [技术栈](#技术栈)
- [开发：从零构建 APK](#开发从零构建-apk)
- [项目结构](#项目结构)
- [版本说明](#版本说明)
- [已知限制](#已知限制)
- [下一步计划](#下一步计划)
- [贡献者](#贡献者)
- [许可证](#许可证)

---

## 截图

设置页（服务列表、顶栏开关、主题与配置入口）：

![设置页](docs/settings-screenshot.jpg)

> 这张截图来自较早的版本，界面细节（顶部服务栏收起、文件页工具条）已经变化。欢迎提更好的截图 —— 见 [贡献方式](#下一步计划)。

---

## 功能

### 文件管理（三后端）

一个原生文件浏览器，同一套界面背后可以接三种服务端，在「设置 → 服务设置 → 文件管理」里切换：

- **FileBrowser** —— 原生 FileBrowser REST API（项目最早的后端）
- **WebDAV** —— 标准 WebDAV（`PROPFIND` / `PUT` / `MOVE` / `DELETE`，Basic auth），可直接接 Alist / OpenList WebDAV 口、nginx / Apache 的 DAV 模块、各家 NAS 的 WebDAV 服务
- **FBQ（FileBrowser Quantum）** —— FileBrowser 的活跃分支，query 参数风格的新 API，支持多存储源

三端通用的能力：

- 浏览 / 网格与列表视图 / 排序 / 多选与批量操作 / 系统返回键逐级返回
- 上传、下载、新建文件夹、重命名、复制、移动、删除
- **重名冲突先问你**：目标目录已有同名项时弹「覆盖 / 自动重命名 / 取消」，不会一声不吭把旧文件盖掉
- **文件预览** —— 文本与代码（自动识别 UTF-8 / GBK）、图片、HTML、PDF / Office、视频（全屏 + 画中画）、音频
- **在线编辑** —— 文本 / 代码直接编辑并保存
- **下载交给系统 DownloadManager** —— 在后台跑、通知栏有进度，App 内「下载管理」页看进度 / 取消 / 清除

各后端的差异能力：

| 能力 | FileBrowser | WebDAV | FBQ |
|---|---|---|---|
| 文件夹 / 多选 ZIP 打包下载 | ✅ | — | ✅ |
| 流式搜索（边搜边出） | ✅ | — | ✅ |
| 分享链接创建与管理 | ✅ | — | ✅ |
| 文件详情 + MD5/SHA 校验和 | ✅ | — | ✅ |
| 音视频内联播放（不转码） | ✅ | ✅ | ✅ 服务端流式 |
| 服务端转码播放（码率/容器不适合直连时用） | — | — | ✅ FBQ v2.2+ |
| 字幕（内嵌 + 外挂，客户端渲染） | — | — | ✅ |
| 文档服务端预览（首页渲染） | — | — | ✅ |
| 多存储源切换 | — | — | ✅ |

### 顶栏服务栏

- 「设置 → 服务设置」里给任意服务勾选「在顶栏显示」，启用的服务以图标形式排在文件页顶部，横向自由滚动，**数量不限**
- 点击服务图标 → 展开为**内嵌页面**（复用同一个 Store，与 Tab 页共享状态）或**跳转官方 App**（Immich / Talebook）
- 顶部居中的小把手可以**收起/展开服务栏**，收起后文件列表多出约 96px；状态会记住（重进页面、重启 App 都保持）

### NAS 系统管理（Unraid / Portainer）

- 系统资源**仪表盘** —— CPU / 内存 / 阵列环形进度
- **磁盘列表** —— 温度、容量、状态，按 PARITY / DATA / CACHE 分类
- **Docker 容器** —— 启动 / 停止 / 重启 / 暂停 / 恢复 + 容器详情
- **虚拟机管理**（Unraid）—— 启动 / 停止 / 重启 / 暂停 / 恢复
- 自动刷新（5s 间隔，20s 超时保护）
- **双后端**（设置中切换，Tab 图标随之变化）：
  - **Unraid**（默认）—— GraphQL 直连；不同版本 Unraid API 的字段集不同，用 introspection 自动探测，老版本缺 `restart` 时自动 `stop → start` 兜底
  - **Portainer** —— REST API + Access Token（v1 `X-Api-Key` / v2 `Bearer` 自动区分）

### 媒体与阅读服务

每个服务都有专属页面 + 状态层 + 抽屉菜单，并遵循同一套约定（单例轮询放在 Store 里，避免 Tab 页和顶栏卡片同时抢资源）：

| 服务 | 能做什么 |
|---|---|
| **Jellyfin** | 媒体库 / 季与剧集 / 详情页 / 手势播放器（进度、倍速、音轨字幕选择）/ 直播电视频道 / 投屏 / 播放进度回传服务端（接着看）/ 可改用系统外置播放器 |
| **Emby** | 与 Jellyfin 同协议，复用同一套界面，同样支持投屏 |
| **Navidrome** | 专辑与歌曲 / 完整播放器 / 后台播放 / 锁屏与通知栏控制 / 歌词（桌面悬浮、系统播放器内、锁屏三种显示）/ 歌单管理与歌曲增删 |
| **Audiobookshelf** | 书库 / 章节续播 / 书签 / 倍速与睡眠定时 / 迷你播放器 / 后台播放 |
| **Komga** | 漫画与系列书架 / 阅读器（翻页、条漫、分区点击翻页、书签、RTL）/ 整卷缓存离线阅读 |
| **Talebook** | 书库 / 书架 / 搜索 / 在线阅读 / 内嵌登录 / 本地「最近浏览」 |
| **OpenList** | 文件浏览与上传 / 排序 / 多选工具栏 / 推送到 aria2 下载 |
| **qBittorrent** | 任务列表与筛选 / 新建下载 / 开始暂停删除 / 速度统计 |
| **aria2** | JSON-RPC 直连：任务列表 / 新建 URL、磁力与种子（纯下载不做种）/ 全局选项 / 暂停恢复移除 |
| **Immich** | 跳转官方 App（相册类功能各自官方 App 更完整） |

### 投屏到电视（原生 SSDP + UPnP）

- 播放器里点投屏图标 → 扫同一局域网内的电视 / 盒子（SSDP 组播自动发现，**服务端不需要装 DLNA 插件，电视也不需要装任何客户端**）
- 选中后由本 App 作为 UPnP 控制端，电视直接从媒体服务器拉流；App 变成遥控页：进度条（5s 同步）、暂停/恢复、跳转、退出投屏
- 手机与电视在同一局域网即可，服务端在公网（反代 / 内网穿透域名）也没问题

### 下载任务管理

- 文件下载走 Android 原生 `DownloadManager`（Kotlin 模块），文件落在 `Download/One NAS/`
- App 内「下载管理」页：进度条、状态、取消、删除、全部清除
- 精确的权限检测：Android 11+「所有文件访问权限」直接引导到系统设置页

### 主题与配置

- 浅色 / 深色 / 跟随系统（含原生 splash 与图标主题适配）
- 桌面图标可选：默认图标 + 三个社区投稿图标，设置页一键切换
- 「关于」页可检查更新：有新版本直接在 App 内下载 APK 并拉起系统安装器，不用跳浏览器
- 配置**导出 / 导入**（AES 加密，含各服务口令），换机一次搞定
- 服务列表长按拖拽排序，Tab2 / Tab3 可指定任意两个服务

---

## 支持的后端服务

App 不自带后端，全部直连你已有的服务：

| 服务 | 说明 |
|---|---|
| FileBrowser | 文件管理（项目最早的后端；上游已归档） |
| FileBrowser Quantum (fbq) | 文件管理，FileBrowser 的活跃分支，API 与 FileBrowser 不兼容 |
| 任意 WebDAV 服务 | 文件管理（Alist / OpenList / nginx / Apache / 各家 NAS） |
| Unraid + Unraid API 插件 | NAS 管理（实测 4.32～4.35+ 自动适配） |
| Portainer | NAS 管理（v1 / v2） |
| Jellyfin / Emby | 影视媒体库（已适配 Jellyfin v12 的新认证头） |
| Navidrome | 音乐 |
| Audiobookshelf | 有声书 |
| Komga | 漫画 |
| Talebook | 电子书 |
| OpenList | 网盘聚合文件 |
| aria2 | 下载（JSON-RPC） |
| qBittorrent | BT 下载 |
| Immich | 相册（跳转官方 App） |

---

## 技术栈

| 层 | 技术 |
|---|---|
| 框架 | React Native 0.86 + Expo SDK 57（Android only） |
| 语言 | TypeScript |
| 状态管理 | Zustand + AsyncStorage 持久化 |
| 导航 | @react-navigation/native + bottom-tabs |
| 文件/上传 | expo-file-system + expo-document-picker |
| 后台下载 | Android `DownloadManager`（原生 Kotlin 模块） |
| 音视频 | expo-video + expo-audio（Media3 / ExoPlayer，含为 fbq 流的必要 patch） |
| 投屏 | 原生 SSDP 组播 + UPnP AVTransport（`UpnpModule.kt`） |
| 网页/文档 | react-native-webview、expo-intent-launcher（PDF/Office 交给系统应用） |
| 图标 | react-native-svg + 自定义 SVG |
| 依赖补丁 | patch-package（`patches/`，改 expo-video / expo-audio 的播放器行为） |
| 后端 | 无独立后端，直接对接各服务的 REST / GraphQL / JSON-RPC |

---

## 开发：从零构建 APK

### 环境

- Node.js 20+
- JDK 17（Temurin）
- Android SDK 35/36 + NDK 27.x（Gradle 由 wrapper 自带 8.14.3）

### 安装依赖

```bash
npm install
# Windows / 中国大陆网络环境额外执行（换国内镜像 + 修 BOM）：
powershell -ExecutionPolicy Bypass -File ./fix-android-env.ps1
```

### 构建与安装

```bash
cd android && .\gradlew.bat assembleRelease

adb install -r android/app/build/outputs/apk/release/app-release.apk
```

产物：`android/app/build/outputs/apk/release/app-release.apk`（约 40 MB，**仅 arm64-v8a**）。
调试用 `assembleDebug`（约 52 MB）。开发时接 Metro 调试：`npx expo start --android`。

### 贡献前的两点说明

- 各后端 API 的实测坑、命名与实现约定都写在 [`AGENTS.md`](./AGENTS.md)（例如 FileBrowser 的 copy/rename 必须 `PATCH`、WebDAV 目录 `PROPFIND` 必须带尾斜杠、fbq 的 `/media/stream` 必须带 `Range`）
- `npx tsc --noEmit` 目前有一批**历史遗留**报错（不影响 Babel 打包），改动前后数量应持平，别把它当本次改动引入的问题

---

## 项目结构

```
src/
├── App.tsx                          # 入口（SafeArea + StatusBar + TabNavigator）
├── navigation/TabNavigator.tsx      # 文件 / Tab2 / Tab3 / NAS 管理 / 设置（Tab2、Tab3 自选服务）
├── screens/
│   ├── FileScreen.tsx               # 文件管理（三后端 + 顶栏卡片 + 服务栏收起）
│   ├── ServiceScreen.tsx            # 通用服务入口（无专属页面的服务走这里）
│   ├── NasManagementScreen.tsx      # NAS 管理后端路由壳（unraid / portainer）
│   ├── DockerScreen.tsx / PortainerScreen.tsx
│   ├── JellyfinScreen.tsx  NavidromeScreen.tsx  AudiobookshelfScreen.tsx
│   ├── KomgaScreen.tsx  TalebookScreen.tsx  OpenListScreen.tsx
│   ├── QBitTorrentScreen.tsx  Aria2Screen.tsx
│   └── SettingsScreen.tsx           # 服务器/服务配置、排序、主题、关于
├── components/                      # ServiceBar / ServiceHeader / ServiceDrawer / FullScreenModal /
│   │                                # FilePreviewModal / FolderPickerModal / Cast*（投屏）
│   └── <service>/                   # 各服务的子组件（播放器、抽屉、详情页、阅读器…）
├── stores/                          # appStore（全局）+ 每个服务各自的 Store（含单例轮询）
└── lib/
    ├── api/
    │   ├── client.ts                # apiFetch / apiGraphQL / buildUrl 底层
    │   ├── fileManager.ts           # 文件后端统一分发层（上层界面不关心后端种类）
    │   ├── filebrowser.ts / webdav.ts / fbq.ts
    │   ├── unraid.ts / unraidCapabilities.ts / portainer.ts
    │   ├── jellyfin.ts(+Cache/Playback/Queue) / navidrome.ts(+Cache)
    │   ├── audiobookshelf.ts / komga.ts(+Cache) / talebook.ts(+Cache)
    │   └── aria2.ts / qbittorrent.ts / openlist.ts
    ├── upnp/                        # SSDP 发现包装、DIDL-Lite 拼装、投屏流 URL
    ├── theme.ts / constants.ts / fileTypes.ts / sort.ts / storage.ts
    ├── subtitles.ts / lyricsDisplay.ts / audioController.ts / systemVolume.ts
    ├── downloadManager.ts           # 原生 DownloadManager 封装
    ├── android-intent.ts            # 跳 Immich / Talebook 官方 App
    ├── cryptoPolyfill.ts            # Hermes 下为 crypto-js 提供 getRandomValues
    └── versionInfo.ts               # 各后端的 App 侧功能版本号与更新日志

android/app/src/main/java/com/unraiddash/app/
├── DownloadManagerModule.kt         # 后台下载、所有文件访问权限
├── UpnpModule.kt                    # SSDP 组播发现 + UPnP SOAP 控制（投屏）
├── SystemVolumeModule.kt            # 媒体音量
├── PackageManagerModule.kt          # 检测/跳转官方 App
├── QbAuthModule.kt                  # qBittorrent 会话 Cookie
├── navidromelyrics/                 # 锁屏歌词（原生 MediaSession 通知扩展）
└── MainActivity.kt / MainApplication.kt
```

---

## 版本说明

这个项目有**两套版本号**，别搞混：

- **App 版本**（`app.json` 的 `version` + Android `versionCode`）—— 整个 App 发新版时才动，对应 GitHub Release 与 APK。
- **各后端功能版本**（`src/lib/versionInfo.ts`）—— 每个后端（文件管理 / WebDAV / FBQ / Jellyfin / Navidrome…）在「设置 → 关于」里各自的 `vX.Y.Z` 与更新日志。它跟服务端本身的版本无关，只表示 App 对某个后端的支持程度。

完整历史见 [Releases](https://github.com/yangjian1412/OneNAS/releases)；App 内的「设置 → 关于 → 各服务」能直接点开对应后端的更新日志。

---

## 已知限制

- 只编译 **arm64-v8a**（真机用）；要在 x86_64 模拟器上跑，需自行给 `android/app/build.gradle` 加 abi
- **iOS 未适配**：代码是纯 RN，但没有 iOS 工程与图标/splash 配置
- WebDAV 后端不支持搜索、分享、校验和、ZIP 打包（协议本身没有这些能力）
- 投屏只做播放控制（播放/暂停/跳转），不做字幕与音轨切换；`api_key` 会出现在给电视的流 URL 里（仅局域网可见）
- FBQ 若配置了长期 API Token，服务端不发 `viewToken`，音视频会自动降级到下载直链（功能可用，但不是服务端流式）
- Immich 只做跳转，相册功能请用官方 App

---

## 下一步计划

- 主题色自定义、更多服务图标
- 候选新后端：Sonarr / Radarr / Lidarr、Syncthing、Transmission、Vaultwarden、Nextcloud
- 文件列表缩略图（FBQ 有预览接口）

**你最想要哪个？** 直接开 issue 提需求，或者提 PR —— 加一个新服务页面是有固定套路的（见 [`AGENTS.md`](./AGENTS.md) 的 Service page conventions）。

---

## 贡献者

感谢以各种方式为本项目出力的人：

- [@shenslink-top](https://github.com/shenslink-top) —— 提供应用图标（深黑背景那张，App 内叫「无限链路」）

欢迎更多图标 / 截图 / 功能投稿 —— 见 [下一步计划](#下一步计划) 怎么参与。

---

## 许可证

Released under the [MIT](./LICENSE) License.

Copyright (c) 2026 六分仪
