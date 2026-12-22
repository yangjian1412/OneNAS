# Expo HAS CHANGED

Read the exact versioned docs at https://docs.expo.dev/versions/v57.0.0/ before writing any code.

## Project context

- Android-only React Native app (Expo SDK 57 + RN 0.86)
- Java toolchain: JDK 17 (Temurin)
- Android SDK 35/36 with NDK 27.x
- Gradle 8.14.x
- Builds via `gradlew.bat assembleDebug` in `android/`, output is `arm64-v8a` only (~52 MB)
- For China installs, run `fix-android-env.ps1` after every `npm install` (BOM + Aliyun mirror patches)
- Use Windows PowerShell 5.1 — `&&` chained commands don't work, use `cmd1; if ($?) { cmd2 }`
- See [README](../README.md)（中文）/ [README.en.md](../README.en.md)（English）for full context

## App identity

- Display name: **One NAS** (`app.json name` + `android/.../res/values/strings.xml app_name`)
- Package: `com.unraiddash.app`
- Slug: `one-nas`

## 两套版本号：App 版本 ≠ 各后端功能版本（别搞混）

- **App 版本**：`app.json` 的 `version`（+ Android `versionCode`）—— 只有整个 App 发新版才动。
- **各后端功能版本**：`src/lib/versionInfo.ts` 里的 `SERVICE_VERSIONS`，就是「设置 → 关于」里每个后端（文件管理 / WebDAV / FBQ / Jellyfin / Navidrome…）显示的 `vX.Y.Z` 和点开后的更新日志。**改动了某个后端对应的功能，就要 bump 它那一项的 `version` 并追加一条 `entries`**（items 写成用户能看懂的一句话，跟已有条目同风格）。这一层版本号跟服务端真实版本无关，是 App 侧对该后端支持程度的编号。
- **发版命名**：App 版本不变、只补某个后端的功能时，GitHub release 名写 `v1.0.7（with FBQ 1.0.1）`，**tag 用 ASCII**：`v1.0.7(with-fbq-1.0.1)`（与既有 `v1.0.6（with Navidrome 1.0.4）` / `v1.0.6(with-navidrome-1.0.4)` 一致）。release 附 `app-release.apk`。

## Native modules (Kotlin) under `android/app/src/main/java/com/unraiddash/app/`

- `MainApplication.kt` — registers `DownloadManagerPackage()`
- `MainActivity.kt` — `setTheme(R.style.AppTheme)` before `super.onCreate(null)` to dismiss native splash
- `DownloadManagerPackage.kt` — exposes `DownloadManagerModule`
- `DownloadManagerModule.kt` — methods:
  - `isExternalStorageManager()` → `Environment.isExternalStorageManager()` (precise check, Android 11+)
  - `openAllFilesAccessSettings()` → `Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION` (direct deep-link to All-files-access page)
  - `enqueueDownload(url, fileName, authToken)` → `DownloadManager.enqueue(Request.addRequestHeader("X-Auth", token).setDestinationInExternalPublicDir(Downloads, "One NAS/$fileName"))`
  - `enqueueDownloadWithHeader(url, fileName, headerName, headerValue)` → same as above but with arbitrary header (used for WebDAV `Authorization: Basic xxx`)
  - `queryProgress(downloadId)` → `{bytesDownloaded, totalBytes, status, uri, reason}`
  - `cancelDownload(downloadId)` / `removeDownload(downloadId)` → `DownloadManager.remove`

## AndroidManifest permissions

- `INTERNET`
- `READ_EXTERNAL_STORAGE` (maxSdkVersion 32)
- `WRITE_EXTERNAL_STORAGE` (maxSdkVersion 32)
- `MANAGE_EXTERNAL_STORAGE` (Android 11+)

## Splash screen (native two-phase)

- `android/app/src/main/res/values/styles.xml` `AppTheme` defines `android:windowBackground = @drawable/splash_window`
- `AppTheme` extends `Theme.AppCompat.DayNight.NoActionBar`, transparent status/nav bar, edge-to-edge
- `android/app/src/main/res/values/colors.xml` → `window_background = #FFFFFF` (light); `values-night` → `#1a1a2e`
- `drawable/splash_window.xml` = layer-list: `@color/window_background` + 居中" One NAS" 位图（`drawable/splash_text.png`，深蓝 `#1b3a8c` / `drawable-night/splash_text.png` 浅蓝 `#64b5f6`），位图显式 340×113dp
- 位图垂直位置：item `gravity="center_horizontal|bottom"` + `bottom="150dp"`（屏幕下方约 1/4 区域，避免居中显得偏高）
- Android 12+ 系统 splash（`windowSplashScreen*`）：
  - `windowSplashScreenBackground = @color/window_background`
  - `windowSplashScreenAnimatedIcon = @drawable/splash_empty`（**透明 shape**，让系统 splash 只显示纯色，与窗口背景衔接无缝）
  - `windowSplashScreenIconBackgroundColor = @android:color/transparent`
- 文字 PNG：`drawable/splash_text.png` 1440×480 透明背景，用 `System.Drawing` 渲染 "One NAS" Segoe UI Bold 170px
- **无 JS SplashView**（`src/components/SplashView.tsx` 已删）—— `App.tsx` 直接渲染 `<TabNavigator />`，省 400ms 强制等待
- **不调用 `expo-splash-screen`**（项目未装该包），原生 splash 由系统自动管理

## Adaptive icon

- `mipmap-anydpi-v26/ic_launcher.xml` (and `ic_launcher_round.xml`) reference:
  - `<background android:drawable="@color/splashscreen_background"/>` — theme-aware background
  - `<foreground android:drawable="@mipmap/ic_launcher_foreground"/>` — deep-blue rack icon (`cbi--nas-v2.svg`, fill `#1b3a8c`) at 65% size
  - `<monochrome android:drawable="@mipmap/ic_launcher_monochrome"/>` — white version for Android 13+ themed icons
- `mipmap-{m,h,xh,xxh,xxxh}dpi/` — `.webp` files generated via `sharp` from `assets/cbi--nas-v2.svg`

## 桌面图标切换（可选图标 alt2/3/4）

- 机制 = **4 个 activity-alias**（`LauncherDefault/Alt2/Alt3/Alt4`，都带 MAIN/LAUNCHER、targetActivity=`.MainActivity`）。MainActivity 自己**没有** launcher filter —— 否则默认图标永远留在桌面去不掉。任何时刻必须恰好启用一个 alias（先启用目标再禁用其余，见 `AppIconModule.setIconVariant`）
- 原生模块 `AppIconModule.kt`/`AppIconPackage.kt`（手动注册在 MainApplication）：`getIconVariant()` 读 `getComponentEnabledSetting`（DEFAULT=跟随 manifest 默认值），`setIconVariant(id)` 切启用状态。JS 包装 `src/lib/appIcon.ts`，**真值在 PackageManager，不在 JS/AsyncStorage**，设置页每次进页面读一次
- 生成资源：`scripts/gen-app-icons.mjs`（sharp）。源图 `assets/icons/icon2.png icon3.jpg icon4.png` → 各密度 legacy webp（API 24-25）+ adaptive 前景（artwork 缩到画布 66% 居中，四周透明）+ `preview-*.png`（设置页选择器用）。**改源图后要重跑该脚本**
- adaptive background 色 = 各源图四角采样色（`colors.xml` 的 `ic_launcher_altN_background`），这样安全区外看不出接缝。整幅方形图绝不能直接当 foreground（会被圆形遮罩裁掉边）
- 设置页「应用图标」区块：`APP_ICON_OPTIONS`（SettingsScreen 模块级）4 个预览缩略图，选中描边+勾。`appIconAvailable()` 为 false 时整块隐藏
- 换图标后桌面刷新由 launcher 决定（可能几秒）；系统设置里的应用图标仍是 manifest 的 application icon（默认），这是系统行为，接受

## 检查更新 / GitHub 主页（关于弹窗内）

- `SettingsScreen` 的「版本与更新」FullScreenModal 顶部两个按钮：GitHub 主页（`Linking.openURL(GITHUB_URL)`）、检查更新
- 检查更新 = `GET https://api.github.com/repos/yangjian1412/OneNAS/releases/latest`（AbortController 8s 超时）。tag 形如 `v1.0.9(with-x)`，`versionNumbers()` 正则取 `x.y.z` 三段与 `APP_VERSION`（来自 `Constants.expoConfig.version`）比 → 有新版弹「立即下载」
- **App 内下载安装**（用户要求，不跳浏览器）：原生 `UpdateModule.kt`/`UpdatePackage.kt` —— HttpURLConnection 下到 `getExternalFilesDir("updates")`（应用专属目录，不进用户 Downloads、不需要存储权限；`.part` 下载完改名；GitHub 下载走 302 重定向，`instanceFollowRedirects=true`）。JS 1s 轮询 `queryUpdate` 显示进度条 + 取消；成功后 `installUpdate` 用 **FileProvider**（manifest 里 authority `${applicationId}.updatefileprovider`，路径 `res/xml/update_file_paths.xml` = external-files-path/updates）把 apk 以 content:// + GRANT_READ 拉起系统安装器。需要 `REQUEST_INSTALL_PACKAGES` 权限（加了之后 App 才会出现在系统「安装未知应用」列表，名字 = One NAS）
- 开始新下载前 `cleanupOldApks()` 清旧包；下载定时器只在 SettingsScreen 活着时轮询，**下载本身在原生线程继续**，关掉弹窗完成后照常拉起安装器
- 网络失败只报「连不上 GitHub」——国内手机访问 api.github.com 不稳定，这是已知限制

## Unraid GraphQL docker mutations (compatibility)

Unraid API 不同版本的 `DockerMutations` 字段集不同（**严禁**带 `Container` 后缀或 `wait` 参数调用，那是早期错误写法）：

| Unraid API 版本 | `start` | `stop` | `restart` | `pause` | `unpause` |
|---|---|---|---|---|---|
| 4.32.x / 4.33.x / 4.34.x | ✅ | ✅ | ❌ | ✅ | ✅ |
| 4.35.0+ | ✅ | ✅ | ✅ | ✅ | ✅ |

实现位置：
- `src/lib/api/unraid.ts`：暴露 `startContainer`/`stopContainer`/`restartContainer(server, id)` 三个函数（API 与签名保持稳定）
- `src/lib/api/unraidCapabilities.ts`：introspection 探测 `{ __type(name: "DockerMutations") { fields { name } } }`，结果按 `server.id` 缓存在内存（**不持久化**到 AsyncStorage，避免服务端升级后旧缓存误导）
- `restartContainer` 路由：有 `restart` → 直接用；没有 → fallback `stop` + `await sleep(RESTART_FALLBACK_DELAY_MS=1500)` + `start`
- 服务端返回 `Cannot query field`/`Unknown field` 错误时自动 `invalidateDockerCapabilities(server.id)`，下次重新探测
- DockerScreen mount 时 `useEffect(() => { unraidServers.forEach((s) => void getDockerCapabilities(s)) }, [unraidServers])` 预探测，避免首次操作多 ~100ms

错误信息提示：探测到缺失字段时（如极端旧 API 无 `start`），返回 `{ ok: false, error: '当前 Unraid API 版本不支持 start 容器，请升级 Unraid API 插件至 ≥ 4.35' }`，走 DockerScreen 现有的 `Alert.alert('操作失败', result.error)`。

VM mutations (`vm { start/stop/reboot/pause/resume/forceStop/reset }`) schema 稳定，无需特殊处理。

## NAS 管理双后端（Unraid / Portainer）

- 设置 → 服务设置 → NAS 管理 可切换 `unraid` 或 `portainer`（`appStore.nasManagementBackend`，默认 `unraid`，持久化）
- `NasManagementScreen` 是路由壳：`backend === 'portainer'` 时渲染 `PortainerScreen`，否则渲染 `DockerScreen`（Tab4 图标也随后端切换：`docker` / `unraid`）
- **Portainer 与 Unraid 配置完全独立**：Unraid 走 `servers[]`（type `unraid`），Portainer 走 `appStore.portainerServer`（`PortainerConfig`：`{ id, name, url, apiToken }`），不共享字段
- `src/lib/api/portainer.ts`：认证头按版本分支 —— Portainer v1.x 用 `X-Api-Key`，v2.x 用 `Authorization: Bearer <Access Token>`（`getJson`/`fetchPortainerDashboard` 内部处理）
- `portainerPing` 先 `GET /api/endpoints` 拿端点列表，`pickDefaultEndpoint` 取第一个；仪表盘数据 = endpoint 信息 + `GET /api/endpoints/{id}/docker/containers/json?all=1`
- 容器操作 POST `/api/endpoints/{id}/docker/containers/{cid}/{action}`（start/stop/restart/pause/unpause/kill）
- 空态文案："未配置 Portainer" → 设置 → 服务设置 → NAS 管理 切换为 Docker（Portainer）并配置服务器

## Jellyfin / Emby 投屏（原生 SSDP + UPnP，不依赖服务端 DLNA 插件）

- **本 App 是控制端 + 客户端 UPnP controller**，不再走 Jellyfin/Emby 服务端的 DLNA server。即使 Jellyfin 与电视在不同网段（SSDP 组播不能跨 VLAN），只要手机与电视在同一 LAN 即可投屏。
- **原生模块（`android/app/src/main/java/com/unraiddash/app/UpnpModule.kt`）**：
  - `discoverRenderers(timeoutMs)`：UDP 组播 `M-SEARCH * HTTP/1.1 / ST:ssdp:all`（端口 1900，目标组播 `239.255.255.250`），收集 SSDP 响应里 `Location` 指向的 UPnP device description URL，逐个 GET XML 解析出 `friendlyName`、`manufacturer`、`modelName`、`UDN`、`AVTransport` service 的 `controlURL`（拼上 `URLBase` 拿到绝对 URL）
  - `setAVTransportURI(controlUrl, currentUri, metadataXml?)` → SOAP `SetAVTransportURI`
  - `play/pause/stop/seek(controlUrl, [targetSeconds])` → 对应 SOAP action
  - `getTransportInfo(controlUrl)` → SOAP `GetTransportInfo`，返回 `CurrentTransportState`
  - `getPositionInfo(controlUrl)` → SOAP `GetPositionInfo`，返回 `RelTime` / `TrackDuration`
  - **必须**在发送组播前 `WifiManager.createMulticastLock("upnp:multicast").acquire()`，否则 Android 默认丢掉 `239.255.255.250` 包
- **JS 层（`src/lib/upnp/`）**：
  - `discovery.ts` 包装 `NativeModules.UpnpModule`（自动 fallback 检查 `isAvailable()`）
  - `didl.ts` 拼 DIDL-Lite XML（`buildDidlLite({ itemId, title, itemClass, duration, albumArtUri })` + `formatDuration(seconds)`）
  - `streamUrl.ts` 构造 Jellyfin `/Videos/{itemId}/stream?Static=true&DeviceId=one-nas-dlna-tv&api_key={token}` 给电视直连拉流
- **状态层（`src/stores/jellyfinCastStore.ts`）**：
  - `target: UpnpDevice`（不再存 JellyfinSession）
  - `startCast(server, target, itemId, itemName, opts?)`：build 流 URL + DIDL-Lite → `setAVTransportURI` → `play` → 启 5s 轮询
  - `refresh()` 轮询 `getPositionInfo` + `getTransportInfo` 同步位置/暂停状态
  - `pause / unpause / seek / stopCast` 直接调 SOAP；`stopCast` 同时停电视并清 store
- **UI**：
  - 入口：`JellyfinPlayer` 顶部 `connectedTv` 图标按钮 → `CastDeviceListModal`（`src/components/CastDeviceListModal.tsx`）mount 时 `discoverRenderers(5000)` 扫电视
  - 投屏成功 → 关闭本地播放器 → `CastRemotePage`（`src/components/CastRemotePage.tsx`）接管显示，含进度条（5s 轮询刷新）+ 暂停/恢复 + 退出投屏
- **网络前提**：
  - 手机与电视**同一 LAN**（手机能 SSDP 发现电视）
  - 电视能访问 Jellyfin 服务端（通常 Jellyfin 通过 Lucky 公网域名/反代暴露，电视直接走该 URL 拉流）
- **流 URL 安全**：api_key 作为 query 参数传给电视；仅本机电视/盒子可见（已确认接受此 trade-off）。如未来需要更严隔离可改用 Jellyfin 的"短时 token + X-Emby-Token header"方案，但需要电视支持自定义 HTTP header（多数电视不行）
- **限制**：不实现 UPnP event subscription（用 polling 代替）；仅控制播放/暂停/跳转，不实现字幕/音轨/码率切换；`api_key` 在 URL 里明文（仅本机 LAN 范围）

## FileBrowser copy/rename 必须 PATCH

- 路由：`PATCH /api/resources/{path}?action=copy&destination=...` / `?action=rename&destination=...`（**不能 GET**！）
- 参考实现 `ref-src/filebrowser-src/filebrowser-2.63.18/http/resource.go:212` `resourcePatchHandler` + `patchAction`（line 340）
- `destination` 是**目标完整路径**（含新文件名/文件夹名），不是目标目录；目录目标需要尾斜杠（避免 mod_dav 301 降级同 WebDAV）
- 早期实现漏传 `method`，默认 GET 请求被路由到 `resourceGetHandler` → 返回目录列表 → `requestResource` 看到 200 OK 静默成功 → 用户感觉"没反应"
- `src/lib/api/filebrowser.ts` 的 `copyResource` / `renameResource` 必须显式 `{ method: 'PATCH' }`
- WebDAV 后端不受影响（用 `MOVE`/`COPY` 方法，单独的 `webDavMove`/`webDavCopy` 函数）

## FileBrowser file details

- Long-press / three-dot menu → "详细信息" (between 移动到... and 删除)
- Fetches `GET /api/resources/{path}` for full resource data
- Modal shows: name, path, size (formatFileSize auto B/KB/MB/GB), modified time, resolution (images)
- Directories: file count, folder count
- Files: inline checksum links — MD5/SHA1/SHA256/SHA512, tap to compute via `GET /api/resources/{path}?checksum={algo}`
- `formatFileSize()` and `formatDateTime()` helpers at module level
- `commonParent()` utility for multi-file ZIP URL construction

## FileScreen 顶栏收起/展开

- 收起的对象是 **ServiceBar（顶部选择服务那条，absolute ~96px）**：收起时整条不渲染，且 `withServiceBar` 的 `paddingTop: 96` 一起去掉（App.tsx 外层有 SafeAreaView，不用补状态栏高度）；FileScreen 有 4 个渲染分支，**每处都要** `{!topBarCollapsed && <ServiceBar/>}` + 条件 paddingTop
- 切换按钮是 **header 顶部居中的小把手**（`collapseHandle`：absolute top:0 + left:'50%'，44×20 上圆角，背景同 headerBg，压在标题文字顶部；上箭头=收起、下箭头=展开），语义同底部抽屉的拖拽条。不放 header 右侧 —— 那边已有 5-6 个图标按钮，窄屏挤。收起后 header 成为最顶上一条，↓ 把手是重新展开的唯一入口
- 状态走 appStore `fileTopBarCollapsed` + `setFileTopBarCollapsed`（AsyncStorage 持久化，默认展开）—— 与 `fileSort` 同一套 persist 模式（PersistPayload / init / importConfig / exportConfig 四处都要带上）

## 文件页「本页选项」（写操作行为开关）

- 入口是 header **左起第三个按钮**（返回 / home / **settings 图标**）→ 打开底部面板（复用 `sortSheet` / `modalOverlay` / `modalBackdrop` 那套样式）。Android 返回键靠 Modal 的 `onRequestClose`，不进 BackHandler 链（与排序面板一致）
- **面板里不写解释文字**（用户明确要求）：一行一件事，只有标题 + 控件。「恢复默认」放在标题右侧，不用底部说明行。控件按 App 已有约定：布尔项 = RN `Switch`（`trackColor={{ false: t.border, true: t.primary }}`、`thumbColor="#fff"`，同设置页 / ServiceHeader）；三态项 = 等宽分段（`opsSegItem: flex:1`，选中填 `t.primary`，同预览弹窗的「服务端预览 / 用系统应用打开」）。两者是文件内的 `OptionToggleRow` / `OptionChoiceRow` 小组件，别写进 FileScreen 的渲染函数里
- 状态：appStore `fileOpsPrefs`（`FileOpsPrefs`）+ `setFileOpsPrefs`（**局部合并**，只接收偏好项）+ `setFileLastDst(key,path)`（单独维护 `lastDst`）。默认 `DEFAULT_FILE_OPS_PREFS` = **这套开关上线前的行为**（全不确认/不跳转/不提示），所以升级用户不会突然多弹框。读老配置走 `normalizeFileOpsPrefs` 补默认，别直接展开 `cfg.fileOpsPrefs`
- 面板「恢复默认」只写回五个偏好，**不清 `lastDst`**（那是数据不是偏好）
- 三项流程全在 `FileScreen.submitPicker` / `finish()` 里，是纯前端控制 → fbq / filebrowser / webdav 三家一起生效，别按后端各写一套
- 顺序固定：**确认目标 → 撞名预检 → 发送**。确认用 `confirmThen()`（把原生 Alert 包成 Promise 才能这样写）；取消时**选择器保持打开**，方便改目标
- `afterMoveJump` 只有 `'ask'` 用 Alert（带「去看看」），`'always'`/`'never'` 才用 `showToast()`（FileScreen 本来就有 toast 基建）—— **ask 模式那个框本身就是完成提示，不再叠 toast**，否则两个开关会打架
- **只有移动跳转**，复制不跳（复制跳过去就看不到原目录了）
- `conflictMode` 非 `ask` 时直接执行、**并保持 `actionLoading`**（防用户再点一次，见上面 fbq 双击那次的教训）。`lastDst` 只在成功后记；key = `后端:服务器id:fbq存储源`（换后端/换源不串台），选择器的 `initialPath` 用它
- header 加了第三个左按钮后，`headerTitle.paddingHorizontal` 从 84 提到 **126**（左 3 + 右 3 = 240px，窄屏不压字）

## JS splash flow

- **无 JS splash**：`App.tsx` mount 时直接渲染 `<TabNavigator />`，启动瞬间 RN 接管原生窗口
- 原生 splash → 应用窗口背景（`splash_window` layer-list）→ 主 UI；两阶段文字一致，位置位于下方约 1/4

## FileBrowser downloads

- All downloads go through Android `DownloadManager` via `src/lib/downloadManager.ts`
- File: `/storage/emulated/0/Download/One NAS/<filename>`
- Folder ZIP: `GET /api/raw/{path}?algo=zip`, saved as `<foldername>.zip`
- Multi-file ZIP: `GET /api/raw/{parent}?algo=zip&files=rel1,rel2` — uses `commonParent()` to compute parent dir + relative paths
- `totalBytes = contentLengthLong` (no `coerceAtLeast(0)`) — streaming ZIP returns -1, JS shows "下载中 xx MB" instead of percentage
- UI: toolbar always shows download icon
- In-app `DownloadManage` full-page modal lists tasks with progress bars + status + cancel/remove + "全部清除" button
- Progress polling via `useEffect` interval (every 2s) — calls `pollTaskProgress` + `updateDownload`
- `src/stores/appStore.ts`: `clearDownloads()` action to remove all tasks

## FileBrowser file preview (FilePreviewModal.tsx)

- **Text/code**: `fetch` + `X-Encoding: true` → `decodeText()` (GBK fallback) → `<ScrollView><Text>`
- **HTML**: `react-native-webview` with `source={{ uri: rawUrl }}`
- **Images**: `fetch` + blob + `FileReader.readAsDataURL` → `<Image source={{ uri: dataURI }}` (RN `<Image>` doesn't support headers directly)
- **PDF/Office**: `expo-intent-launcher` `startActivityAsync(ACTION_VIEW)` — downloads to cache, gets content URI, opens system app
- **Video**: `expo-video` `VideoView` + `useVideoPlayer({ uri, headers: { 'X-Auth': token } })` — Media3/ExoPlayer backend, supports fullscreen + PiP
- **Audio**: `expo-audio` `useAudioPlayer({ uri, headers: { 'X-Auth': token } })` — Media3/ExoPlayer backend, custom UI with play/pause/progress/time
- **File category**: `getFileCategory()` in `src/lib/fileTypes.ts` returns `text|image|html|pdf|video|audio|system|other`
- **GBK encoding**: `iconv-lite` + `buffer` polyfill, `decodeText()` chain: UTF-8 strict → iconv gbk → UTF-8 loose

## WebDAV file manager

Alternative file backend. Switch via Settings → 服务设置 → 文件管理 → WebDAV. Uses Basic auth over HTTP(S).

- **PROPFIND 必须显式带 body**：`<?xml version="1.0" encoding="utf-8"?><D:propfind xmlns:D="DAV:"><D:prop><D:resourcetype/><D:getcontentlength/><D:getlastmodified/><D:displayname/></D:prop></D:propfind>`。Alist / OpenList / 部分 NAS 在不带 body 或仅 `<D:allprop/>` 的响应里不返回 `<D:resourcetype>`，导致所有目录被误判为文件（用户曾撞坑）
- **Auth header**: `Authorization: Basic <base64("user:pass")>` — RN Hermes has no `btoa`/`unescape`, so `src/lib/api/webdav.ts` exports a self-contained UTF-8 → Base64 encoder (`utf8Encode` + `toBase64`). **Do not** try `btoa(unescape(encodeURIComponent(...)))` — it throws on Hermes.
- **Listing**: `PROPFIND {url} Depth:1` → multistatus XML (207). The parser MUST accept namespace-prefixed tags: `<D:href>`, `<D:resourcetype>`, `<d:getcontentlength>`, etc. Use the helper `xmlMatch(block, 'href')` in `webdav.ts` (regex `(?:[A-Za-z]+:)?${tag}`).
- **目录 PROPFIND 必须带尾斜杠**：`webDavList` / 目录的 `webDavGetResourceInfo(isDir=true)` 构造 URL 时强制以 `/` 结尾。Apache mod_dav 对无尾斜杠的集合 PROPFIND 返回 301 且 Location 降级为 `http://`，RN fetch 跟随跳转时因 https→http origin 变化丢弃 Authorization 头 → 401（用户实测根因）。文件 PROPFIND 保持无斜杠。
- **Path normalization**: Always pass relative paths (`/foo/bar.txt`) into the API. Helpers: `normalizeRelativePath(p)` strips URL prefixes and trailing slashes; `joinDavUrl(base, sub)` builds the full URL with per-segment RFC 3986 encoding (`encodeDavSegment` = `encodeURIComponent` + 转义 `!'()*`)，正确处理中文 / 非 ASCII 文件名。
- **Auth header accessor**: `webDavAuthHeader(server)` → `Basic ...` — used by fileManager `getAuthHeaders()` for preview fetches.
- **Download**: `webDavDownloadUrl(server, path)` returns the URL; call `enqueueDownloadWithHeader(url, name, 'Authorization', header)` from `src/lib/downloadManager.ts`.
- **Upload**: 必须用 `expo-file-system` 的 `File.upload(url, { httpMethod: 'PUT', uploadType: BINARY_CONTENT, headers })` —— RN/Hermes 没有 WHATWG `File`/`Blob` 全局，`new File(localUri).arrayBuffer()` 会抛 `File is not defined`。FileScreen upload 链路已切到 `expo-file-system`。
- **Preview** (`FilePreviewModal.tsx`): component props now include `backend: FileBackend` + `webdavServer: WebDavConfig | null`. Build `authHeaders` once (`{ Authorization: webDavAuthHeader(...) }` for WebDAV, `{ 'X-Auth': token }` for FileBrowser) and pass to children instead of bare `token`.
  - **Images**: `fetch + blob + FileReader.readAsDataURL` (RN `<Image>` doesn't take headers directly)
  - **Video**: `useVideoPlayer({ uri, headers })` — supports HTTP Range, streams
  - **Audio**: `useAudioPlayer({ uri, headers })` — streams
  - **Text/code/HTML**: `fetch + decodeTextBuffer(buf)` (GBK fallback chain — see `decodeTextBuffer` in `FilePreviewModal.tsx`). **HTML is rendered as source text** — `react-native-webview` cannot inject custom HTTP headers, so HTML preview is source-view (same as text).
  - **PDF/Office**: download to cache via `FileSystem.downloadAsync(url, cachePath, { headers })`, then `expo-intent-launcher startActivityAsync('android.intent.action.VIEW', ...)`. Same flow as FileBrowser.
- **Resource info**: `webDavGetResourceInfo(server, path)` — `PROPFIND Depth:0` returns `{ path, name, isDir, size, modified }`.
- **Unsupported in WebDAV mode (UI 完全隐藏)**：search header 图标、share 管理 header 图标、详情 modal 中 checksum 区域、action sheet "打包下载"（仅 filebrowser）。底层函数（`fmSearchStream` / `fmGetShares` / `fmCreateShare` / `fmDeleteShare` / `fmGetFileChecksum`）保留 stub 返回 `ok:false` 兜底。

## FileBrowser Quantum（fbq）第三文件后端

FileBrowser 已归档，**fbq（FileBrowser Quantum）是它的活跃分支**，但 API 形态与 `filebrowser.ts` 不兼容，所以是独立客户端 `src/lib/api/fbq.ts`，不是给 filebrowser.ts 加分支。

- **切换**：设置 → 服务设置 → 文件管理 → `FileBrowser / WebDAV / FBQ`（`appStore.fileBackend`，三态持久化）。配置独立：`appStore.fbqServer`（`FBQConfig { id,name,url,username,password,apiToken?,source? }`），不进 `servers[]`（照 WebDAV / Portainer 惯例）。`url` 里要包含 fbq 的 `http.baseURL` 前缀（`ServerConfig` 装不下 basePath，所以不能用 `buildUrl()`）。
- **路由全部改 query 参数**（Go 1.22 ServeMux 精确匹配）：旧的 `/api/resources/{path}`、`/api/raw/{path}` 在 fbq 上 **404**。列目录/详情 `GET /api/resources?path=&source=`，建目录 `POST ...&isDir=true`，上传 `POST ...&override=true`，删除 `DELETE ...?path=&source=`，下载/打包 `GET /api/resources/download?file=<path>&source=&algo=zip`（`file` 可重复）。
- **改名/复制/移动 = `PATCH /api/resources` + JSON body** `{items:[{fromSource,fromPath,toSource,toPath}],action:'copy'|'move'|'rename'}`；`207` = 部分成功（响应里 `failed[]` 要报错），`409` = 冲突。
- **每个请求都要 `source`（存储源）**：可访问源用 `GET /api/settings/sources` 枚举。模块内保存 activeSource（`setActiveSource`/`getActiveSource`），这样 `fileManager.ts` 的函数签名不变；多于一源时文件页顶栏显示切换器。
- **认证**：`POST /api/auth/login` 响应体是**裸 JWT**（返回 JSON 说明被登录策略挡住）。请求可带 `Authorization: Bearer <jwt>` 或 `?auth=<jwt>`（服务端 `ExtractToken` 优先读 query）——图片/播放器这类不能加 header 的地方用 `?auth=`，取舍同 Jellyfin DLNA 的 `api_key`（仅本机/内网可见）。可选长期 API Token（`FBQConfig.apiToken`）填了优先。
- **重要限制**：配了长期 API Token 时 fbq 不给 `viewToken`（`requireWebSessionForViewToken` 只认网页会话型 token），于是 `/media/stream`、转码都不可用 → 音视频自动降级到 `resources/download` 直链（`supportsInlineView()` 判断）。
- **列表响应结构**：`{type:'directory',source,path,folders[],files[],viewToken}`，条目用 `type:'directory'` 判断目录（不是 `isDir`），目录 path 带尾斜杠，根目录拼法不同 → `mapItem()`/`joinPath()` 统一归一化成 `/a/b/c` 形式，与其它后端一致。
- **分发层的字段名要显式映射**：`fbq.listFiles` / `fbq.getFileChecksum` 返回的是 `data`，而 `fileManager.listDir` / `fileManager.getFileChecksum` 对上暴露的键是 `files` / `hash`。必须手写映射 —— TS **不会**报错（非字面量返回值的多余字段是合法的结构兼容），出问题的表现是「请求 200、条目 N 条，页面却是空的」这种静默 bug，靠类型检查抓不出来。
- **内联播放**：`GET /api/media/stream?source=&file=&viewToken=`（**必须带 Range**：不带 Range 时服务端**不写任何响应就直接关闭连接** —— 源码里 `serveStreamByteRange` 是想返回 416 + `Content-Range: bytes */size`，但客户端实测收到的是 0 字节、连状态行都没有；Range 写法不对也一样。单次响应最多 4 MiB = `maxStreamRangeBytes`；viewToken TTL 15 分钟）。`viewToken` 按存储源发放，列表里带的那个放久了会过期 → 播放前总是 `POST /api/resources/view-token?source=` 取一次（服务端会复用并续期），客户端按源缓存到过期前。`ensureViewToken` 返回 `{token, error}`：403/401 这类原因要能显示到界面上，否则用户只看到"不能播放"。
- **播放地址（一律先试原生内联流，不自动降级）**：`fbq.streamFallbackUrl(cfg, path, token)` = `GET /api/resources/download?file=&source=&auth=`，等价于 fb 的 `/api/raw`（`http.ServeContent` 给 200 全量，Range 可选、无 4 MiB 分片限制、不需要 viewToken）。**音视频绝不能加 `inline=true`**：`resolveDownloadInlineDisposition` 对音视频 + inline 直接返回 403 `ErrUseMediaStream`（服务端就是要你用 /media/stream）。**关键路径上不做任何探测**（原来的 `probeMedia` 已删）：拿到 viewToken 就把原生流地址交给播放器 —— 探测要另开一条连接并把响应读干净，首字节慢的服务端上它自己就是延迟。换地址只在用户点按钮时发生（见下），保留 viewToken：转码会话不依赖 `/media/stream`。
- **原生流式「多久都不播、也不报错」的真正原因（已修，别再往网络/编码上找）**：`/media/stream` **不带 Range 时服务端不写任何响应就关闭连接**，而 media3 第一次打开文件时**按 HTTP 语义就是不发 Range**（`HttpUtil.buildRangeRequestHeader(position=0, length=C.LENGTH_UNSET)` 返回 `null`，反编译 media3 1.9.0 确认；只有 position>0 才发 `bytes=<pos>-`）。于是播放器每次首开都拿到「连接被关闭」→ `OkHttpDataSource` 抛 IOException → ExoPlayer 当成网络错误一直重试，**界面表现就是：永远读不到时长，也不报错**。之前看到的「换下载直链 150ms 起播」并不是直链更快，而是 `/resources/download` 不带 Range 会给 200 —— 两个端点对「无 Range」的处理不同而已。修法见下下条（客户端补 Range）。
- **定位这类问题的最快手段：PC 直连服务端 + raw socket**（这台 fbq 的公网地址 PC 是能连的，别只靠手机 logcat）。用 PowerShell `SslStream` 手写 HTTP/1.1 请求才能看到真相：`HttpWebRequest`/`HttpClient` 对「没有 body 的错误响应」只会报「基础连接已关闭」。实测：`/media/stream` 无 Range → 0 字节；`Range: bytes=0-` → 206 + `Content-Range: bytes 0-4194303/25128989`；`bytes=0-1023` → 206；`bytes=abc` → 0 字节；`/resources/download` 无 Range → 200 全量。
- **media3 对「自己没要 Range 却收到 206」是宽容的**（反编译 `OkHttpDataSource.open` 确认）：只有 416 走特殊分支、以及 200 且 position>0 时丢弃前段字节；其余按 `Content-Length` 读满即止。所以补 `Range: bytes=0-` 安全，也和浏览器对 `<audio>/<video>` 的做法一致（这正是 fbq 网页端一直正常的原因）。
- **播放器健康检查 `usePlaybackHealth(player, url, { onSlow, onLoaded })`（音视频共用）**：每 250ms 看一次 `currentStatus.isLoaded`/`duration`；超过 `MEDIA_SLOW_MS = 2000` 还没读到 → `onSlow`（只写一行说明），读到时长 → `onLoaded`（把说明清掉）。**不自动换播放地址**（用户要求）：慢的时候给一个按钮自己点 —— 音频在时间下方 `audioSwitchBtn`，视频在工具条上，文案 `换下载直链播放` / `换回流式播放`（`switchToDownload`/`switchToNative`，`nativeMediaRef` 存原生地址用来切回）。**不做会话级“这台服务端不能用内联流”的记忆**（每次都要先试原生），也**没有「用系统播放器打开」入口**（用户明确说有了下载直链就不需要）；`SystemViewer` 仍用于文档类（下载后 `ACTION_VIEW`），`MIME_MAP` 里补音视频类型是为那条路径服务，否则 Android 只弹一堆不相干的应用。
- **播放器的两处 patch（都在 `patches/`，改完 `npx patch-package expo-video` / `npx patch-package expo-audio` 重新生成）**：`DataSourceUtils`（expo-video）与 `AudioModule.httpClient`（expo-audio）的 OkHttpClient 都做了三件事：①**给 `/media/stream` 补 `Range: bytes=0-`**（`addInterceptor`：请求本身没有 Range 且路径以 `/media/stream` 结尾时才补，其它请求不动 —— 这是原生流式能不能播的关键，见上两条）；②只允许 HTTP/1.1（OkHttp 默认协商 h2，实测那条 h2 流会在拿到响应头前被 `StreamResetException: INTERNAL_ERROR`，同 URL 走 h1 正常）；③整个进程共用一个 client（否则每次播放都新建连接池、重新 TLS 握手）。注意 `npx patch-package expo-audio` 前要删掉 `node_modules/expo-audio/android/build`（超 260 字符的 .dex 路径会让 git 报 "Filename too long"），并把 patch 里 `local-maven-repo/**`（aar 和它的 md5/sha* 是构建产物）删掉，否则 fresh install 后校验和与服务端的 aar 不一致。`expo-audio` 那份 patch 还含锁屏媒体控件的自定义按钮，别覆盖掉。
- **定位手段**：播放器的问题看 logcat —— `adb -s <dev> logcat -d -v time --pid=<pid>`（PowerShell 里别用 `$pid`，那是只读自动变量），找 `ExoPlayerImplInternal: Playback error`。expo-video/expo-audio 走 Media3 + `media3.datasource.okhttp`，栈里出现 `Http2ExchangeCodec` 说明这条 URL 是 https/h2；`StreamResetException: stream was reset: INTERNAL_ERROR` 发生在 `open()`/`takeHeaders` 阶段＝还没拿到响应头，是服务端/反代在这条流上动手，不是编码问题。
- **文档预览走服务端渲染**（与 fbq 网页端一致）：`GET /api/resources/preview?path=&source=&size=xlarge`（small 256 / large 640 / xlarge 1024，其它值按 small），mupdf 只渲染**首页**成 JPEG。能不能渲染看列表里的 `hasPreview`（`setFilePreviewFlags`：服务端没编译 mupdf → `HasDocConvertableExtension` 为 false → `hasPreview:false`），所以 `FileItem.hasPreview` 要带上来；false 时直接落到系统应用并说明原因。页面图只有 1024px，RN `Image` 里读不清文字，所以用 `react-native-webview` 显示 base64 图片，缩放/拖动交给系统手势。PDF 默认仍用系统应用（多页更完整），但提供「服务端预览」切换。
- **服务端转码（仅 v2.2+）**：`POST /api/media/transcode/sessions` → `GET /media/transcode/sessions/{id}/index.m3u8` → 客户端把清单里的分段/`EXT-X-MAP` URI 改写成绝对 URL 并补 `?auth=` → 写到 cache 目录当本地 m3u8 播放（Media3 能播本地清单 + 远程分段），播放期间按服务端给的间隔 `PATCH .../heartbeat`，退出时 `DELETE` 会话。**能力探测**：`GET /media/transcode/sessions` 非 404 才显示「转码播放」按钮（v2.1.x 没有这套路由）。
- **字幕**：`GET /api/media/metadata`（字幕轨列表，内嵌 + 外挂都列出来）+ `GET /api/media/subtitles?path=&name=&embedded=true`（文本）。**expo-video 不支持外挂字幕文件**，所以自己解析 SRT/VTT（`src/lib/subtitles.ts`）并叠加渲染，用 `player.timeUpdateEventInterval` + `timeUpdate` 事件同步时间，不 patch expo-video。
- **本期不做**：列表缩略图（`/api/resources/preview` 只用于文档预览，不在列表里显示）。搜索 `GET /api/tools/search?query=&sources=csv` 无流式接口 → `fmSearchStream` 签名不变，内部一次取完再喂 `onItem`。
- 参考源码在 `ref-src/filebrowser-quantum-src/`（`.gitignore` 已忽略），路由权威来源 `backend/internal/web/httpRouter.go`。
- **写操作被拒先看「存储源的路径权限」，不是看用户是不是 admin**：fbq 从某版起把文件写权限拆到每个存储源（`SourceFilePermissions`：view/download/modify/delete/create），`permissions.admin` 只管管理界面，`defaultPermissions` 默认只给 view+download，迁移时旧全局权限会被搬进 `backendScopes`（见 `backend/cmd/migrate.go` `normalizeUserScopesBeforeSQLite`）。查自己账号的权限：`GET /api/users?username=self`（任何登录用户都行，返回 `scopes[].permissions`）；查谁在什么时候做了什么：`GET /api/tools/activity?eventType=move,delete&from=&to=`（只记 fbq 自己 API 上的操作，别的程序直接改文件它不记，**失败不留记录** —— 所以「后台有记录」就等于「那次成功了」）。全部失败时服务端返回 **HTTP 500 + 同一份 `{succeeded,failed}`**，`failed[].message` 才是原因（`user is not allowed to modify` 这类），别把状态码当结论。
- **非 2xx 必须读 body**：PATCH 全失败 = 500、部分成功 = 207，两种都带 `{succeeded,failed}`。fbq 前端 `resources.js` 的 `moveCopy` 专门绕开「非 2xx 就抛」的 fetchURL 来解析 body，`fbq.ts` 的 `patchAction` 同理不走 `request()`。实测（v2.1.0-stable）：文件→已存在文件 **直接覆盖（200）**；目录→已存在目录/文件 = `file exists` / `not a directory`（500）。
- **`overwrite` 参数服务端基本不看**：`resource.go` 里 `req.Overwrite` 只用于配额计算，物理移动是裸 `os.Rename`（`fileutils.MoveFile`）。目录撞名唯一的脱困口是 `rename:true` → `addVersionSuffix()`（`名字(1)`）。所以 App 的「覆盖」= **先 DELETE 旧目标再发**（`FileScreen.submitPicker`/`submitEdit` 的冲突跟进），「自动重命名」= `rename:true`，跟网页端 `useListingClipboard` 的 checkConflict → replace-rename prompt 同语义。
- **重名必须「发送前」预检，不能只靠错误回来再问**：文件 → 已存在文件时 `os.Rename` **直接覆盖并返回 200**（只有目录 → 目录/文件才回 500），所以纯靠 reactive 的 `file exists` 检测会漏掉文件移动 —— 表现是「一声不吭把旧文件盖掉」。网页端 `checkConflict` 也是发送前拿目标目录名单比对。App 同理：`submitPicker` 先 `fmListDir(目标)` 取名单，`submitEdit` 直接查当前目录的 `files`；撞名先弹「覆盖 / 自动重命名 / 取消」再发。
- **移动选择器的「使用当前目录」必须有 busy 保护**（`FolderPickerModal` 的 `busy` prop + `submitPicker` 开头 `actionLoading` 检查）：模态框要等 `await` 完才关，那 ~100ms 里再点一次 = 第二个 PATCH，而源已经移走 → `could not resolve source path` → **明明移成功了却弹「移动失败」**（annie 移「刘昭评书…」实录，后台只有一条成功记录）。重命名的「确定」本来就有 `disabled={actionLoading}`，移动这边漏了。
- **失败也要 `loadDir`**：服务端可能其实做完了（双击 / 网络断开），不刷新的话「实际移动了、列表还是旧的」。

## Aria2（JSON-RPC 客户端）

- **端点**：`normalizeFromService` 会给 URL 末尾补 `/jsonrpc`；`secret` 必须 `.trim()`（粘贴带的尾空格 → `token:xxx␠` → 服务端只回 `Unauthorized`）。
- **错误在 body 里，不在状态码里**：aria2 出错是 **HTTP 400/500 + JSON-RPC error 体**（`{"error":{"code":1,"message":"Unauthorized"}}`）。所以 `call()` 先 `res.text()` 再 `JSON.parse`，有 `error` 就按它报错（并翻成人话），不能 `if (!res.ok) throw new Error('HTTP 400')` —— 那样真实原因（密码不对 / 方法不存在）就被埋了。
- **必须有超时**：`call()` 用 `AbortController` 8s。RN 的 fetch 不带超时时，「TCP 连上但对方不应答」会永远挂着，`initWithService` 的 `await aria2Ping()` 不返回就永远不会 `setError` —— 界面表现就是**永远转圈、也不报错**。（这次就是这样：反代 6800 那条规则没把 `/jsonrpc` 转给 aria2，Lucky 自己回了 404 页，raw socket 才看得见。）
- **`tellStopped` 的体积是坑**：它的每一项带 `files`，而 `files.uris` 会把同一个带 sign 的 URL 重复多次 → 实测每条 ≈5.3 KB。`tellStopped(0,1024)` = **5.4 MB**（PC 直连 4.8s），`tellStopped(0,25)` = 132 KB，**不带 `files` 的 25 条只要 5 KB**。所以：① 用 key 白名单（`tellStopped(token, offset, num, keys)` / `tellWaiting(token,0,n,keys)` / `tellActive(keys)`），keys 里必须留 `files`（文件名、「重试」的链接都在里面）；② 已完成**分页**（`STOPPED_PAGE=20`）；③ 只有切到「已完成」tab 才取第一页，不参与轮询。
- **aria2 按 FIFO（最旧在前）返回 stopped**，要显示最新的：第一页取 `offset = numStopped - PAGE`，再把返回的数组 `reverse()`；「上拉更多」= 继续往前取窗口。
- **计数用服务端的**：tab 上的数字和顶部统计都取 `getGlobalStat` 的 `numActive/numWaiting/numStopped`（`numStopped` 含 complete/error/removed，`numStoppedTotal` 是历史总数）。用本地数组长度会出现「上方统计 1000、tab 显示 (0)」这种看着像 bug 的样子。
- **轮询不能重叠**：store 里 `loadInFlight` 标志 + `AUTO_REFRESH_MS = 3000`（原来 1s 一轮，每轮压一条几 MB 的请求，互相挤死，数据一阵有一阵没）。某一项失败时保留上一次的数据，别把列表刷空。
- **排查手段**：PC 能连用户家的公网域名，直接 POST JSON-RPC 最快（`aria2.getVersion` + `token:xxx`；PowerShell 里 JSON 引号容易写错，出现 `{"code":-32700,"message":"Parse error."}` 基本就是自己拼错了 body）。证书是公网 CA 的，`Invoke-RestMethod` 能直连。

## Service page conventions (drawer + screen + store)



Every service page (jellyfin, emby, navidrome, audiobookshelf, talebook, aria2, qbittorrent, openlist) MUST follow these conventions.

## react-native-draggable-flatlist 使用注意

- **整个页面只用一个 `NestableScrollContainer`** 包住整页内容，`NestableDraggableFlatList` 作为其后代直接渲染（不要再套一层 `NestableScrollContainer`）
- **切忌嵌套第二个 `NestableScrollContainer`**：每个容器都创建独立的 Provider（`useSetupNestableScrollContextValue` 每次实例化独立 state/sharedValue），`NestableDraggableFlatList` 的 `setOuterScrollEnabled(false)` 只禁用它所在的**最近一层** ScrollView。若再套内层容器，内层 list 的 drag 把 scroll 禁用在内层，外层页面 ScrollView 仍可滚动 → 长按拖拽时**屏幕滚、目标不跟随**
- 库自身语义：`NestableScrollContainer` 即 RNGH `ScrollView` + Provider，`NestableDraggableFlatList` 通过同一 context 读取 `outerScrollOffset/containerSize/scrollViewSize` 做 autoscroll，并切 `outerScrollEnabled` 协调外层 scroll。所以必须让列表与外层 ScrollView 共享同一个 Provider
- 示例：`src/screens/SettingsScreen.tsx` 服务排序：整个 `header`/页面内容放进**一个** `<NestableScrollContainer>`，`sortMode` 时直接渲染 `<NestableDraggableFlatList data={rows} .../>`（无内层 ScrollView 包裹）

### Store contract (zustand)

```ts
interface ServiceState {
  server: ServerConfig | null   // 当前服务配置；initWithService 写入
  data: ...                     // 该服务的核心数据
  loading: boolean
  error: string | null
  autoRefresh: boolean          // 全局共享：所有 screen 实例读到同一个值
  setAutoRefresh: (v: boolean) => void

  setServer: (s: ServerConfig | null) => void
  setError: (e: string | null) => void
  logout: () => void

  initWithService: (service: ServiceConfig) => Promise<void>
  refresh: () => Promise<void>
  ...service-specific actions
}
```

### Singleton polling (CRITICAL)

If the service supports auto-refresh, the **store** owns a module-level `setInterval` and the **screen never** writes `useEffect` with `setInterval`. This prevents multiple screen instances (tab2/3 + top-bar inline) from racing each other.

Template inside the store file:

```ts
let pollTimer: ReturnType<typeof setInterval> | null = null
function stopPolling() { if (pollTimer) { clearInterval(pollTimer); pollTimer = null } }

export const useServiceStore = create<ServiceState>((set, get) => {
  const startPolling = () => {
    stopPolling()
    const s = get()
    if (!s.autoRefresh || !s.server) return
    pollTimer = setInterval(() => { void get().refresh() }, AUTO_REFRESH_MS)
  }
  return {
    /* ... */
    setAutoRefresh: (v) => {
      set({ autoRefresh: v })
      AsyncStorage.setItem(KEY, v ? '1' : '0').catch(() => {})
      if (v) startPolling(); else stopPolling()
    },
    setServer: (s) => { set({ server: s }); startPolling() },
    initWithService: async (svc) => { /* ... */; startPolling() },
    logout: () => { stopPolling(); set({ server: null, ... }) },
  }
})
```

Export a `loadXxxAutoRefreshPersisted(): Promise<boolean>` helper. Call it from `appStore.init()` after main config load and apply via `useServiceStore.setState({ autoRefresh: v })`.

### Screen header layout

Three-column header. Use the generic component at `src/components/ServiceHeader.tsx`. Three modes:

```ts
// download (aria2 / qbittorrent) — 标题 + 自动开关 + 刷新
<ServiceHeader
  mode="download"
  t={t}
  title={server.name}
  onMenuPress={() => setDrawerOpen(true)}
  autoRefresh={autoRefresh}
  setAutoRefresh={setAutoRefresh}
  onRefresh={() => { void refresh() }}
/>

// filebrowser (openlist) — 标题 + 副标题 + 刷新，无自动开关
<ServiceHeader
  mode="filebrowser"
  t={t}
  title={server.name}
  subtitle="已登录（admin）"   // optional status sub-line
  onMenuPress={() => setDrawerOpen(true)}
  onRefresh={() => { void refresh() }}
/>
```

**Reference**: navidrome / talebook are the canonical searchable layouts (search box in the center, menu/back on the left, no auto-refresh switch). They keep their own `NavidromeHeader` / `TalebookHeader` components. New searchable services should follow the same pattern; new download / filebrowser services must use `<ServiceHeader>`.

### ServiceDrawer (side drawer)

Use the generic component at `src/components/ServiceDrawer.tsx`. It slides in from the **left** (75% width), with:

- **Header (top)**: X close button (top-right corner)
- **User section**: circular avatar (first letter of `userInfo.avatar` or `name`) + display name + server URL
- **Menu items**: list of `DrawerItem` rows (icon + label + chevron-right), `destructive` flag tints text/border red
- **Footer (bottom)**: divider + `版本号: {version}` (optional) + `类型: {type}`

Props:

```ts
<ServiceDrawer
  visible={open}
  onClose={() => setOpen(false)}
  userInfo={{ name: server.name, url: server.url, avatar: server.username }}
  versionInfo={{ type: 'qBittorrent', version: '...' }}  // optional
  items={drawerItems}
  t={t}
/>
```

The drawer must handle its own back-button (use `BackHandler.addEventListener` inside the component, ignore when not visible).

### Settings pages (full-screen modal with X close)

All **settings pages** (configured per-service: download settings, basic settings, download-tool settings, common settings, server settings, etc.) must use the generic full-screen modal at `src/components/FullScreenModal.tsx`:

```tsx
<FullScreenModal visible={open} onClose={() => setOpen(false)} title="下载设置" t={t}>
  <ScrollView contentContainerStyle={{ padding: 18, paddingBottom: 40 }}>
    {/* form fields */}
  </ScrollView>
</FullScreenModal>
```

`FullScreenModal` is a real RN `<Modal>` (full-screen, slide animation) with:
- Top header: **X close icon top-right** (NOT a "关闭" text button)
- Title centered
- Children scrollable

For the **settings class** (download settings, basic settings, etc.) → **use FullScreenModal**. For the **action class** (add task, add URL, mkdir, add server, config) → keep the bottom-sheet Modal (slides up from bottom with rounded top corners, "取消" / "确认" buttons at the bottom). The two are visually and semantically distinct: settings pages are persistent configuration, action sheets are ephemeral tasks.

### Top-bar mount

Service screens are mounted in TWO places: the dedicated tab (`ServiceScreen`) and the top-bar overlay (`ActiveServiceView` in `FileScreen.tsx`). Both must use the **same** store singleton — that's why the polling lives in the store, not in the screen.

When mounted in `ActiveServiceView`, the elevation of the overlay (`styles.activeServiceRoot` in `FileScreen.tsx`) must be greater than `ServiceBar`'s elevation (currently 30 vs 20) so the overlay receives touch events on Android.

## Service back-button handling

Each service screen mounted on a stack (tab + top-bar overlay) MUST intercept the hardware back button itself. Pattern (see `NavidromeScreen.tsx:235-249` for canonical):

```ts
const sub = BackHandler.addEventListener('hardwareBackPress', () => {
  if (!isFocusedRef.current) return false
  // 1) Close any open modal / drawer / keyboard
  if (drawerOpen) { setDrawerOpen(false); return true }
  if (searchOpen) { setSearchOpen(false); return true }
  // 2) Pop stack if nested
  if (navigation.canGoBack()) { navigation.goBack(); return true }
  // 3) Ask parent to close overlay / exit to tab1
  if (onRequestClose) { onRequestClose(); return true }
  return false
})
```

Applied to all 4 download/filebrowser services (`Aria2Screen`, `QBitTorrentScreen`, `OpenListScreen`, plus top-bar `AudiobookshelfScreen` via `FileScreen.tsx:1257`). Do **not** add a `!isFocused` gate or 2000ms double-back-press — both lead to swallowed events; rely on `isFocusedRef` only.

## Talebook local browse history

Talebook 服务端**没有**"最近浏览"端点（`/api/recent` 是"最近添加"的新书推荐，与浏览无关；`/api/reading` 是"在读"，不是"已读"）。实现在客户端：

- `src/stores/talebookStore.ts`：
  - `initRecent(serviceId)` —— mount 时从 AsyncStorage `talebook:recent:<serviceId>` 读取最近浏览列表
  - `addRecent(book, serviceId)` —— `handleBookPress` 入口去重、`.slice(0, 10)`、写回 AsyncStorage
  - `recentBooks` —— 在 store state 中暴露给 Screen 渲染
- `src/screens/TalebookScreen.tsx`：首页"最近浏览"行直接读 `recentBooks`，最大 10 本，最新的在最前
- 跨服务隔离：每个 `serviceId` 独立存储，互不干扰

## Service drawer back-button handling

`ServiceDrawer` 自身必须监听 BackHandler：visible=false 时 `return false` 放行，visible=true 时关抽屉并 `return true`。**严禁**在外层 Screen 中拦截抽屉状态（会产生焦点冲突）。
