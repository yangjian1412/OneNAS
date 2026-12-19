export interface ServiceChangelogEntry {
  version: string
  items: string[]
}

export interface ServiceVersionInfo {
  key: string
  name: string
  version: string
  entries: ServiceChangelogEntry[]
}

export const SERVICE_VERSIONS: ServiceVersionInfo[] = [
  {
    key: 'filebrowser',
    name: '文件管理',
    version: '1.0.4',
    entries: [
      {
        version: '1.0.4',
        items: [
          '文件页左上角多了「本页选项」：移动/复制前是否先确认目标、移动后是否跳转到目标目录（每次询问/总是/不跳）、完成后是否显示轻提示',
          '确认框和完成提示都会写明完整目标路径 —— 之前移完界面上没有任何地方说目标在哪，只能自己猜',
          '可选「目录选择器从上次目标开始」：按后端和存储源分别记住上次移到的目录，连续整理时少点很多层',
          '可选同名冲突默认动作（询问 / 自动重命名 / 覆盖）：批量整理时不用一路点确认。默认仍是询问',
          '这些开关会记住，也在配置导出导入里；默认值与之前行为一致，升级不会突然多弹框',
        ],
      },
      { version: '1.0.3', items: ['顶栏可收起/展开：收起后隐藏顶部服务栏（选存储源那条），文件列表更大；状态会记住'] },
      { version: '1.0.2', items: ['文件详情与 MD5/SHA 校验和'] },
      { version: '1.0.1', items: ['全格式预览编辑：文本/代码/图片/HTML/音视频/PDF/Office，支持 GBK 编码'] },
      { version: '1.0.0', items: ['上线文件管理：目录浏览、搜索、ZIP 打包下载、下载管理'] },
    ],
  },
  {
    key: 'webdav',
    name: 'WebDAV',
    version: '1.0.0',
    entries: [{ version: '1.0.0', items: ['上线 WebDAV 后端：浏览、上传、下载、预览'] }],
  },
  {
    key: 'fbq',
    name: 'FBQ',
    version: '1.0.2',
    entries: [
      {
        version: '1.0.2',
        items: [
          '移动/重命名撞上同名项时不再直接报错，照网页端弹「覆盖 / 自动重命名」让你选',
          '「使用当前目录」按钮加防双击：移动成功却弹失败提示的问题修掉',
          '失败原因翻成人话（找不到路径 / 没权限 / 重名…），不再是原始 JSON；失败后目录也刷新，不会留着旧列表',
          '空文件夹下不再显示一排排查用的诊断文字；视频播放失败显示短句，原始错误收进小字',
        ],
      },
      {
        version: '1.0.1',
        items: [
          '修复音视频内联流不出声：播放请求缺 Range 时服务端会直接断开连接，客户端补上后 flac 等可直接起播、拖进度',
          '播放慢时不擅自换地址，给「换下载直链播放」按钮，可切到下载直链或切回流式',
          '拿不到内联凭证时说明原因，并改走下载直链',
        ],
      },
      { version: '1.0.0', items: ['上线 FileBrowser Quantum 后端：浏览、搜索、分享、打包下载、预览与播放（含服务端字幕/转码）'] },
    ],
  },
  {
    key: 'unraid',
    name: 'Unraid',
    version: '1.0.0',
    entries: [
      { version: '1.0.0', items: ['上线 NAS 管理：CPU/内存/磁盘仪表、Docker 容器与虚拟机管理'] },
    ],
  },
  {
    key: 'portainer',
    name: 'Portainer',
    version: '1.0.0',
    entries: [{ version: '1.0.0', items: ['上线 Portainer 后端：Docker 容器管理'] }],
  },
  {
    key: 'jellyfin',
    name: 'Jellyfin',
    version: '1.0.2',
    entries: [
      { version: '1.0.2', items: ['直播电视频道'] },
      { version: '1.0.1', items: ['DLNA 投屏到电视'] },
      { version: '1.0.0', items: ['上线 Jellyfin：媒体库浏览、影片详情、手势视频播放器'] },
    ],
  },
  {
    key: 'emby',
    name: 'Emby',
    version: '1.0.1',
    entries: [
      { version: '1.0.1', items: ['DLNA 投屏到电视'] },
      { version: '1.0.0', items: ['上线 Emby：与 Jellyfin 同套浏览与播放界面'] },
    ],
  },
  {
    key: 'navidrome',
    name: 'Navidrome',
    version: '1.0.4',
    entries: [
      { version: '1.0.4', items: ['系统播放器加「词」按钮，直接开关系统播放器歌词', '歌曲长按菜单加「歌曲信息」详情', '全屏播放器的歌词当前行居中显示'] },
      { version: '1.0.3', items: ['歌单管理与歌曲操作（多选、增删歌曲）'] },
      { version: '1.0.2', items: ['歌词三种显示模式（桌面悬浮/系统播放器/锁屏）'] },
      { version: '1.0.1', items: ['后台播放与完整播放器'] },
      { version: '1.0.0', items: ['上线 Navidrome：音乐库浏览、在线播放'] },
    ],
  },
  {
    key: 'audiobookshelf',
    name: 'Audiobookshelf',
    version: '1.0.2',
    entries: [
      { version: '1.0.2', items: ['迷你播放器'] },
      { version: '1.0.1', items: ['播放器增强：倍速、睡眠定时、书签、播放列表'] },
      { version: '1.0.0', items: ['上线 Audiobookshelf：书库、章节续播、后台播放'] },
    ],
  },
  {
    key: 'talebook',
    name: 'Talebook',
    version: '1.0.2',
    entries: [
      { version: '1.0.2', items: ['内嵌登录页 + 我的书架兼容'] },
      { version: '1.0.1', items: ['最近浏览记录'] },
      { version: '1.0.0', items: ['上线 Talebook：书库、在线阅读、书架'] },
    ],
  },
  {
    key: 'komga',
    name: 'Komga',
    version: '1.0.3',
    entries: [
      { version: '1.0.3', items: ['修复不同分辨率与阔屏适配：翻页按真实屏幕宽度对齐', '修复条漫模式页码显示与跳页/书签定位不准', '修复 RTL 翻页方向与按钮文案错位'] },
      { version: '1.0.2', items: ['阅读器重制：条漫模式、分区点击翻页、书签'] },
      { version: '1.0.1', items: ['系列书架与整本缓存'] },
      { version: '1.0.0', items: ['上线 Komga：漫画库、系列详情、阅读器'] },
    ],
  },
  {
    key: 'openlist',
    name: 'OpenList',
    version: '1.0.1',
    entries: [
      { version: '1.0.1', items: ['推送文件到 aria2 下载'] },
      { version: '1.0.0', items: ['上线 OpenList：浏览、上传、排序、多选工具栏'] },
    ],
  },
  {
    key: 'aria2',
    name: 'Aria2',
    version: '1.0.2',
    entries: [
      { version: '1.0.2', items: ['修复打开页面就一直转圈：已完成列表改成按需分页读取', '连接失败会给明确原因（RPC 密码不对 / 地址不是 JSON-RPC / 无响应超时），不再只是转圈', '三个标签的数量改用服务端统计，与上方数据一致'] },
      { version: '1.0.1', items: ['支持磁力链接与种子下载（纯下载模式，不做种）'] },
      { version: '1.0.0', items: ['上线 Aria2：任务列表、新建下载、任务管理'] },
    ],
  },
  {
    key: 'qbittorrent',
    name: 'qBittorrent',
    version: '1.0.0',
    entries: [{ version: '1.0.0', items: ['上线 qBittorrent：任务列表、新建下载、任务管理'] }],
  },
  {
    key: 'immich',
    name: 'Immich',
    version: '1.0.0',
    entries: [{ version: '1.0.0', items: ['上线 Immich 快捷入口（跳转官方 App）'] }],
  },
]
