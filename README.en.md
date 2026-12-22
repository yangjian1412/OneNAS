# One NAS

[简体中文](README.md) | **English**

Do you self-built a NAS and then missed the one unified app that prebuilt NAS boxes ship with? Do you have so many self-hosted services that you end up installing an app for each of them? Some official apps are big and heavy, every one of them carries its own media player, and some services only have a web UI at all.

This project started when I accidentally picked Unraid on my first NAS, missed the fnOS wave, and found myself staring at what the commercial NAS apps could do — so I built my own NAS client during the vibe-coding boom. It packs the common open-source services into a single app, so a NAS without an official app (or one running nothing but third-party services) can get about 80% of the native-app experience.

Please try it out, and please add more service pages if you build them. All the code is AI-written; improvements and refactors are very welcome. It is fully open source — just keep the original author credited (@六分仪 / liufenyi).

---

**Just want to try it:** download `app-release.apk` from the [Releases page](https://github.com/yangjian1412/OneNAS/releases/latest) (~40 MB, arm64-v8a, Android 7.0+). If you already have an older build installed, install over it — release builds reuse the debug signing key.

## Contents

- [Screenshots](#screenshots)
- [Features](#features)
  - [File manager (three backends)](#file-manager-three-backends)
  - [Top service bar](#top-service-bar)
  - [NAS system management](#nas-system-management-unraid--portainer)
  - [Media and reading services](#media-and-reading-services)
  - [Casting to your TV](#casting-to-your-tv-native-ssdp--upnp)
  - [Download task management](#download-task-management)
  - [Themes and configuration](#themes-and-configuration)
- [Supported backends](#supported-backends)
- [Tech stack](#tech-stack)
- [Building an APK from scratch](#building-an-apk-from-scratch)
- [Project layout](#project-layout)
- [About version numbers](#about-version-numbers)
- [Known limitations](#known-limitations)
- [What's next](#whats-next)
- [Contributors](#contributors)
- [License](#license)

---

## Screenshots

The settings page (service list, "show in top bar" switches, theme and configuration entry):

![Settings](docs/settings-screenshot.jpg)

> This screenshot is from an older build — the top service bar can now be collapsed and the file toolbar has changed. Better screenshots are welcome, see [What's next](#whats-next).

---

## Features

### File manager (three backends)

One native file browser; three possible servers behind the same UI, switched under *Settings → Service settings → File manager*:

- **FileBrowser** — the native FileBrowser REST API (the original backend of this project)
- **WebDAV** — standard WebDAV (`PROPFIND` / `PUT` / `MOVE` / `DELETE`, Basic auth). Works with the WebDAV endpoints of Alist / OpenList, nginx or Apache `mod_dav`, and the WebDAV service built into most NAS firmwares
- **FBQ (FileBrowser Quantum)** — the actively maintained fork of FileBrowser, with its query-parameter-style API and multi-storage-source support

Shared across all three backends:

- Browse, grid and list views, sorting, multi-select and batch operations, hardware back button walks up one directory at a time
- Upload, download, create folder, rename, copy, move, delete
- **Name conflicts ask first**: if the destination already holds an item with that name you get *Overwrite / Rename automatically / Cancel* — it never silently replaces your file
- **File preview** — text and code (UTF-8 / GBK detected automatically), images, HTML, PDF / Office, video (fullscreen + picture-in-picture), audio
- **In-app editing** of text and code files, saved back to the server
- **Downloads are handed to the system `DownloadManager`** — they keep running in the background with a system notification, and an in-app download manager shows progress, cancel, remove and clear all

What differs per backend:

| Capability | FileBrowser | WebDAV | FBQ |
|---|---|---|---|
| Folder / multi-select ZIP download | ✅ | — | ✅ |
| Streaming search (results as they arrive) | ✅ | — | ✅ |
| Create and manage share links | ✅ | — | ✅ |
| File details + MD5/SHA checksums | ✅ | — | ✅ |
| Inline audio/video playback (no transcoding) | ✅ | ✅ | ✅ server-side stream |
| Server-side transcoding (when the codec/bitrate won't play directly) | — | — | ✅ FBQ v2.2+ |
| Subtitles (embedded + sidecar, rendered client-side) | — | — | ✅ |
| Server-rendered document preview (first page) | — | — | ✅ |
| Switch between storage sources | — | — | ✅ |

### Top service bar

- Tick *Show in top bar* for any service under *Settings → Service settings*; enabled services appear as icons at the top of the file page, horizontally scrollable, **no limit on how many**
- Tapping an icon either opens it as an **embedded page** (the same store instance as its tab, so state is shared) or **jumps to the official app** (Immich / Talebook)
- A small handle at the top centre **collapses/expands the service bar**, giving the file list about 96px back; the choice is remembered across navigation and app restarts

### NAS system management (Unraid / Portainer)

- Resource **dashboard** — CPU / memory / array shown as ring gauges
- **Disk list** — temperature, capacity and status, grouped by PARITY / DATA / CACHE
- **Docker containers** — start / stop / restart / pause / unpause, plus a container detail sheet
- **Virtual machines** (Unraid) — start / stop / reboot / pause / resume
- Auto refresh (5s interval, 20s timeout guard)
- **Two backends**, switched in settings (the tab icon changes with them):
  - **Unraid** (default) — direct GraphQL; the plugin's mutation fields differ between versions, so capabilities are probed with introspection and, on old APIs without `restart`, it falls back to `stop → start`
  - **Portainer** — REST API with an access token (`X-Api-Key` on v1, `Bearer` on v2, chosen automatically)

### Media and reading services

Every service has its own screen, store and side drawer, all following the same conventions (singleton polling lives in the store, so a tab page and a top-bar card never fight over the network):

| Service | What you get |
|---|---|
| **Jellyfin** | Libraries / seasons and episodes / detail pages / gesture player (scrubbing, speed, audio and subtitle tracks) / live TV channels / casting / playback progress reported back to the server (resume where you stopped) / optionally hand the file to a system player |
| **Emby** | Same protocol as Jellyfin, same UI, casting included |
| **Navidrome** | Albums and songs / full player / background playback / lock-screen and notification controls / lyrics in three display modes (floating on screen, inside the system player, on the lock screen) / playlist management |
| **Audiobookshelf** | Library / resume by chapter / bookmarks / speed and sleep timer / mini player / background playback |
| **Komga** | Manga and series shelves / reader (paged, webtoon, tap zones, bookmarks, RTL) / whole-volume caching for offline reading |
| **Talebook** | Library / shelves / search / in-app reading / embedded login / local "recently viewed" list |
| **OpenList** | Browse and upload / sorting / multi-select toolbar / hand downloads to aria2 |
| **qBittorrent** | Task list with filters / add download / start, pause, remove / speed stats |
| **aria2** | Direct JSON-RPC: task list / add URL, magnet and torrent (download only, no seeding) / global options / pause, resume, remove |
| **Immich** | Opens the official app (photo features are better covered there) |

### Casting to your TV (native SSDP + UPnP)

- Tap the cast icon in the player → the app scans your LAN for TVs and boxes with SSDP multicast discovery. **No DLNA plugin on the server, no client app on the TV needed**
- The app acts as the UPnP control point while the TV pulls the stream from the media server directly; the app becomes a remote: progress bar (synced every 5s), play/pause, seek, stop casting
- Only requirement: phone and TV on the same LAN. The media server may well live on a public domain behind a reverse proxy

### Download task management

- Downloads use the Android native `DownloadManager` (Kotlin module); files land in `Download/One NAS/`
- In-app download manager: progress, status, cancel, remove, clear all
- Precise permission handling: on Android 11+ the "All files access" setting is deep-linked directly

### Themes and configuration

- Light / dark / follow system (native splash and adaptive icon follow the theme too)
- Selectable launcher icons: the default icon plus three community-submitted ones, switchable in Settings
- "About" page can check for updates: new versions download the APK right inside the app and open the system installer — no browser round-trip
- Config **export / import** (AES encrypted, includes every service password) — one step to move to a new phone
- Long-press and drag to reorder services; Tab2 and Tab3 can be any two services

---

## Supported backends

The app has no backend of its own — it talks straight to services you already run:

| Service | Used for |
|---|---|
| FileBrowser | File manager (the original backend; upstream is archived) |
| FileBrowser Quantum (fbq) | File manager — the active FileBrowser fork, API not compatible with FileBrowser |
| Any WebDAV server | File manager (Alist / OpenList / nginx / Apache / NAS vendor WebDAV) |
| Unraid + Unraid API plugin | NAS management (verified against plugin 4.32 through 4.35+) |
| Portainer | NAS management (v1 and v2) |
| Jellyfin / Emby | Video libraries (Jellyfin v12's new auth header is supported) |
| Navidrome | Music |
| Audiobookshelf | Audiobooks |
| Komga | Comics |
| Talebook | E-books |
| OpenList | Cloud-drive aggregation |
| aria2 | Downloads (JSON-RPC) |
| qBittorrent | Torrent downloads |
| Immich | Photos (opens the official app) |

---

## Tech stack

| Layer | Technology |
|---|---|
| Framework | React Native 0.86 + Expo SDK 57 (Android only) |
| Language | TypeScript |
| State | Zustand + AsyncStorage persistence |
| Navigation | @react-navigation/native + bottom-tabs |
| Files / upload | expo-file-system + expo-document-picker |
| Background download | Android `DownloadManager` (native Kotlin module) |
| Audio / video | expo-video + expo-audio (Media3 / ExoPlayer, with the patches the fbq stream needs) |
| Casting | Native SSDP multicast + UPnP AVTransport (`UpnpModule.kt`) |
| Web / documents | react-native-webview, expo-intent-launcher (PDF and Office handed to system apps) |
| Icons | react-native-svg + custom SVGs |
| Dependency patches | patch-package (`patches/`, changes player behaviour in expo-video / expo-audio) |
| Backend | None — direct REST / GraphQL / JSON-RPC calls to each service |

---

## Building an APK from scratch

### Requirements

- Node.js 20+
- JDK 17 (Temurin)
- Android SDK 35/36 + NDK 27.x (Gradle 8.14.3 comes from the wrapper)

### Install

```bash
npm install
# Windows users behind the GFW also run this (mainland mirrors + BOM fix):
powershell -ExecutionPolicy Bypass -File ./fix-android-env.ps1
```

### Build and install

```bash
cd android && .\gradlew.bat assembleRelease

adb install -r android/app/build/outputs/apk/release/app-release.apk
```

Output: `android/app/build/outputs/apk/release/app-release.apk` (~40 MB, **arm64-v8a only**).
`assembleDebug` produces a ~52 MB debug build. For development against Metro: `npx expo start --android`.

### Two notes before you contribute

- The measured API quirks and conventions for every backend are written down in [`AGENTS.md`](./AGENTS.md) — e.g. FileBrowser copy/rename must be `PATCH`, WebDAV collection `PROPFIND` needs the trailing slash, fbq `/media/stream` requires a `Range` header
- `npx tsc --noEmit` reports a number of **pre-existing** errors that do not affect the Babel bundle. Keep the count the same as before your change; don't treat them as yours

---

## Project layout

```
src/
├── App.tsx                          # Entry (SafeArea + StatusBar + TabNavigator)
├── navigation/TabNavigator.tsx      # Files / Tab2 / Tab3 / NAS management / Settings (Tab2–3 user-picked)
├── screens/
│   ├── FileScreen.tsx               # File manager (three backends + top-bar cards + collapsible bar)
│   ├── ServiceScreen.tsx            # Generic entry for services without a dedicated page
│   ├── NasManagementScreen.tsx      # Backend router shell (unraid / portainer)
│   ├── DockerScreen.tsx / PortainerScreen.tsx
│   ├── JellyfinScreen.tsx  NavidromeScreen.tsx  AudiobookshelfScreen.tsx
│   ├── KomgaScreen.tsx  TalebookScreen.tsx  OpenListScreen.tsx
│   ├── QBitTorrentScreen.tsx  Aria2Screen.tsx
│   └── SettingsScreen.tsx           # Servers, services, ordering, theme, about
├── components/                      # ServiceBar / ServiceHeader / ServiceDrawer / FullScreenModal /
│   │                                # FilePreviewModal / FolderPickerModal / Cast* (casting)
│   └── <service>/                   # Per-service subcomponents (players, drawers, details, reader…)
├── stores/                          # appStore (global) + one store per service (owns its polling)
└── lib/
    ├── api/
    │   ├── client.ts                # apiFetch / apiGraphQL / buildUrl primitives
    │   ├── fileManager.ts           # Backend dispatch layer — UI never cares which backend it is
    │   ├── filebrowser.ts / webdav.ts / fbq.ts
    │   ├── unraid.ts / unraidCapabilities.ts / portainer.ts
    │   ├── jellyfin.ts(+Cache/Playback/Queue) / navidrome.ts(+Cache)
    │   ├── audiobookshelf.ts / komga.ts(+Cache) / talebook.ts(+Cache)
    │   └── aria2.ts / qbittorrent.ts / openlist.ts
    ├── upnp/                        # SSDP discovery wrapper, DIDL-Lite builder, cast stream URL
    ├── theme.ts / constants.ts / fileTypes.ts / sort.ts / storage.ts
    ├── subtitles.ts / lyricsDisplay.ts / audioController.ts / systemVolume.ts
    ├── downloadManager.ts           # Wrapper around the native DownloadManager
    ├── android-intent.ts            # Jump to the official Immich / Talebook apps
    ├── cryptoPolyfill.ts            # getRandomValues for crypto-js on Hermes
    └── versionInfo.ts               # Per-backend app-side version numbers and changelogs

android/app/src/main/java/com/unraiddash/app/
├── DownloadManagerModule.kt         # Background downloads, all-files-access permission
├── UpnpModule.kt                    # SSDP multicast discovery + UPnP SOAP control (casting)
├── SystemVolumeModule.kt            # Media volume
├── PackageManagerModule.kt          # Detect / launch official apps
├── QbAuthModule.kt                  # qBittorrent session cookie
├── navidromelyrics/                 # Lock-screen lyrics (native MediaSession notification)
└── MainActivity.kt / MainApplication.kt
```

---

## About version numbers

There are **two version numbers** in this project — don't mix them up:

- **App version** (`version` in `app.json` + Android `versionCode`) — only changes when a whole app build is released; it is what the GitHub Release and the APK carry.
- **Per-backend feature versions** (`src/lib/versionInfo.ts`) — each backend (file manager / WebDAV / FBQ / Jellyfin / Navidrome…) has its own `vX.Y.Z` and changelog shown under *Settings → About*. These have nothing to do with your server's version; they describe how well this app supports that backend.

The full history is in [Releases](https://github.com/yangjian1412/OneNAS/releases); inside the app, *Settings → About → a service* opens that backend's changelog directly.

---

## Known limitations

- Built for **arm64-v8a only** (physical devices). For an x86_64 emulator you need to add the abi filter to `android/app/build.gradle` yourself
- **No iOS support**: the code is plain React Native, but there is no iOS project, icon or splash configuration
- The WebDAV backend has no search, shares, checksums or ZIP packaging — the protocol simply doesn't offer them
- Casting controls playback only (play / pause / seek); no subtitle or audio-track switching, and the `api_key` appears in the stream URL handed to the TV (LAN-only exposure)
- With FBQ, if you configure a long-lived API token the server stops issuing `viewToken`, so audio and video fall back to the plain download URL (playable, just not the server-side stream)
- Immich only links out to its official app

---

## What's next

- Custom theme colours, more service icons
- Candidate backends: Sonarr / Radarr / Lidarr, Syncthing, Transmission, Vaultwarden, Nextcloud
- Thumbnails in the file list (FBQ already exposes a preview endpoint)

**Which one do you want most?** Open an issue, or send a PR — adding a service page follows a fixed pattern (see "Service page conventions" in [`AGENTS.md`](./AGENTS.md)).

---

## Contributors

Thanks to everyone who contributed to this project:

- [@shenslink-top](https://github.com/shenslink-top) — app icon artwork (the dark one, called "Infinity" in the app)

More icon / screenshot / feature contributions are welcome — see [What's next](#whats-next) for how to take part.

---

## License

Released under the [MIT](./LICENSE) License.

Copyright (c) 2026 六分仪
