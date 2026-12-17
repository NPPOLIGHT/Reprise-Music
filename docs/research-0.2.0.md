# 0.2.0 实现前调研与复用记录

2026-12-17。延续[早期音频与外观调研](research.md)的选择。先核对既有播放器、候选仓库和两端 API，再在离线页面、Windows WebView2 和 Android WebView 中验证。具体测试步骤和边界见[本版验证](verification-0.2.0.md)。

## 循环与长音频

| 需求 | 对照来源 | 采用方式与理由 |
| --- | --- | --- |
| 随机对照与试听返回 | [audio-compare](https://github.com/kelvinlim/audio-compare)、[TrackSwap](https://github.com/sinuller/TrackSwap)、[Web Audio 定时起播](https://developer.mozilla.org/en-US/docs/Web/API/AudioBufferSourceNode/start) | 借鉴隐藏版本、打乱顺序和选择偏好。两段都来自同一首已解码歌曲，沿用余韵的播放时钟、试听恢复与统计排除逻辑。随机顺序来自本机随机数，最多保留每首最近 50 次记录。没有引入第二个播放器 |
| 多组接点与原尾奏 | [SeamlessLoopMobile](https://github.com/CPUrising/SeamlessLoopMobile)、[AudioBufferSourceNode](https://developer.mozilla.org/en-US/docs/Web/API/AudioBufferSourceNode) | 继续用原始采样位置保存 A、B、淡化长度和采样率，增加名称和回跳次数。短曲预排最后一次回跳，原尾奏恢复时仅保存需要撤回的淡化帧。分段播放共用位置和回跳运算，暂停与试听保留剩余次数。离线渲染验证正常和跨分段接缝 |
| 分段解码 | [Mediabunny 仓库](https://github.com/Vanilagy/mediabunny)、[数据源](https://mediabunny.dev/guide/media-sources)、[输出接口](https://mediabunny.dev/guide/media-sinks)、[编解码支持](https://mediabunny.dev/guide/supported-formats-and-codecs) | 复用 Mediabunny 的 Input、CustomSource 和 AudioBufferSink 解析容器与解码。由余韵读取授权文件的区间并安排回跳。避免自行维护 MP3、FLAC、MP4、Ogg 和 WAV 解复用器。首尾分析和缓存适用于内存开销较高的文件。实测长 WAV、FLAC 和 MP3 |
| 长曲波形与再次打开 | [wavesurfer.js 大文件建议](https://github.com/katspaugh/wavesurfer.js/blob/main/README.md?plain=1)、[BBC Peaks.js](https://github.com/bbc/peaks.js) | 沿用现有画布编辑器，读取分段时逐步填充 2,100 个波形峰值。在 IndexedDB 中保留最近写入的最多 512 组首尾分析结果和当时的显示峰值，键含摘要、长度、采样率、声道和算法版本。无音频副本，二次打开验证没有重启分析线程 |

### 声音处理的边界

- 短曲的浏览器解码仍走完整缓冲。Android 和桌面在文件达到 28 或 52 MiB、时长超过 220 或 380 秒、预计解码体积超过 76 或 136 MiB 时使用分段路径。未知时长且体积大于 6 MiB 时也优先分段。首次索引需要顺序读取整个文件计算摘要。
- 原生单次区间请求上限 1 MiB。分段路径设置约 4 MiB 输入缓存和通常约 16 MiB 的解码页缓存预算。每页最多 4 秒，保留 4 到 10 页。已安排播放的节点、解码器、标签、图形、系统 WebView 还会占用内存，这些数值不可作为进程总内存上限。
- 音频时钟负责接续，下一个分段提前安排。约有 9 秒播放余量时停止继续填充，计划播放至距 B 约 12 秒内时预取回跳处和淡化区。过慢的存储或 WebView 被系统挂起仍可能中断。未对超长曲目做全曲解码来寻找重复。
- 接缝使用 A 前面的短片段和 B 前的尾部混合，保留 A 上的第一个采样。短曲与长曲使用同一个末端突变修正。在原尾奏出口绕开淡化。逐采样对照能检查执行准确性，音乐上是否合适则保留给听者判断。

## 曲库、歌单与本地迁移

- 对照 [Auxio](https://github.com/OxygenCobalt/Auxio)、[folder-player](https://github.com/shockjiang/folder-player) 和 [DocumentsContract](https://developer.android.com/reference/android/provider/DocumentsContract)。两端保留系统文件选择器的权限边界。Windows 用本机路径授权并跳过重解析点，Android 遍历用户选择的文档树。只保存索引元数据，复用 [idb](https://github.com/jakearchibald/idb) 存取 IndexedDB。检查过增量刷新、相同内容的改名重连和离线启动。
- 两端原生包复用 .NET 和 Java 的 SHA-256。单文件页面的小文件使用 Web Crypto，大文件使用 [@noble/hashes](https://github.com/paulmillr/noble-hashes) 增量计算，保持旧版的内容标识格式。摘要按完整字节计算，重新编码和修改标签会改变摘要。
- 复用 [SortableJS](https://github.com/SortableJS/Sortable) 处理鼠标和触屏拖动，同时提供按键排序。对照 [Sazanami](https://github.com/rsgarrido/sazanami) 的本地使用场景。当前队列、下一首、随机历史、前进历史和剩余回跳次数分开保存。
- 对比 [m3u-parser-generator](https://github.com/Raiper34/m3u-parser-generator) 和 [javascript-playlist-parser](https://github.com/nickdesaulniers/javascript-playlist-parser)。本项目只读取本地 M3U 和 M3U8 歌单，按摘要、相对路径、无歧义文件名作匹配。保留普通播放器能读的 EXTINF，并可附加余韵摘要注释。无需 IPTV、HLS 或远程请求逻辑。
- 参考 [Syncthing 的文件冲突处理](https://github.com/syncthing/docs/blob/main/users/syncing.rst) 和 [jsondiffpatch 的对比展示](https://github.com/benjamine/jsondiffpatch/blob/master/docs/formatters.md)。只展示与曲目有关的具体差异，使用可读时间、次数和歌单曲名。应用前校验全部配置并预览，冲突支持统一和逐项选择。写入失败尝试恢复旧值。用模拟配额失败、重复导入和跨端改名验证，未引入网络同步服务。

## 歌词、音效与设备控制

- [music-metadata](https://github.com/Borewit/music-metadata) 继续读取内嵌歌词、ReplayGain、封面和标记。用 [lrc-kit](https://github.com/weirongxu/lrc-kit) 解析 LRC 时间、偏移和一行多个时间戳。对比 [Apple Music-like Lyrics](https://github.com/amll-dev/applemusic-like-lyrics)，先保留按行显示、点击定位和 Windows 独立桌面歌词。用本机 FLAC 标签和 LRC 验证循环回退、偏移、普通试听与盲听。
- 对照 [Auxio](https://github.com/OxygenCobalt/Auxio) 的响度标签用法和 [Web Audio 滤波器](https://developer.mozilla.org/en-US/docs/Web/API/BiquadFilterNode)。按标签做单曲或专辑增益调整，有峰值时预留保护，五段 EQ 使用浏览器自带滤波器。标签未提供峰值时限制放大。用 FLAC 检查单曲 −4 dB 和专辑 −7 dB。
- 对照 [AudioContext.setSinkId](https://developer.mozilla.org/en-US/docs/Web/API/AudioContext/setSinkId)、[NAudio 设备枚举](https://github.com/naudio/NAudio/blob/main/Docs/EnumerateOutputDevices.md)、[Windows 设置入口](https://learn.microsoft.com/en-us/windows/apps/develop/launch/launch-settings-app)、[Android MediaRouter2](https://developer.android.com/reference/android/media/MediaRouter2) 和 [AudioManager](https://developer.android.com/reference/android/media/AudioManager)。支持时由页面直接切换输出。Windows 只读多媒体默认端点并提供系统混音器入口，Android 使用系统输出选择器或声音设置。不主动扫描蓝牙，不申请麦克风权限，不调整设备总音量。
- 对照 [Quick Media Controls](https://github.com/AnasAttaullah/Quick-Media-Controls) 和 [WPF NotifyIcon](https://github.com/hardcodet/wpf-notifyicon)。本机宿主已有 WinForms，直接使用 NotifyIcon 和窗口媒体命令，收进托盘时尝试注册媒体键，恢复窗口时释放。用隔离配置验证播放、切曲、托盘和桌面歌词。
- 对照 [Android UAMP](https://github.com/android/uamp/blob/main/common/src/main/java/com/example/android/uamp/media/MusicService.kt)、[车载媒体](https://developer.android.com/media/implement/surfaces/cars)、[桌面小组件](https://developer.android.com/develop/ui/views/appwidgets) 和 [小组件宿主](https://developer.android.com/develop/ui/views/appwidgets/host)。继续使用系统 MediaSession，复用同一播放引擎。MediaBrowserService 校验浏览方，浏览项分组分页。用独立测试 APK 连接、订阅、按 ID 播放和实际绑定小组件。实体车机和不同发行渠道的可见性未验证。

## 统计、隐私与节电

对照 [Sazanami](https://github.com/rsgarrido/sazanami)、[Tempo](https://github.com/avinaxhroy/Tempo)、[LogaRhythm](https://github.com/Yasinjahantigh/LogaRhythm-Android) 和 [Android 后台播放](https://developer.android.com/media/media3/session/background-playback)。沿用按本机自然日、歌曲摘要存储音频帧累计值的方式。日历、歌手和专辑排行走同一数据源。统计 CSV 独立导出，控制公式前缀和引号。睡眠定时可从开启时暂停记录。低功耗关闭动态绘制、减少界面刷新。播放期间保留前台服务，暂停后释放设备流。锁屏时通过系统音频流和分析节点验证实际输出。

## 分发检查与随包许可

参考 [Android 验证流程示例](https://github.com/sheaf-project/android/blob/main/docs/VERIFYING.md) 和 [apksigner](https://developer.android.com/tools/apksigner)，使用 SDK 签名验证工具、Python 标准库和现有构建脚本。逐项核对 APK、EXE、ZIP、离线网页、五主题预览和旧版签名证书。没有引入持续集成服务或上传构建结果。

锁定于 package-lock.json。构建工具从安装包逐项读取生产依赖的许可和声明，写入单文件及两端共用页面的 `template#notices`。Windows 目录另附 WebView2 的 LICENSE.txt 和 NOTICE.txt。参考项目仅用于比较，没有嵌入其应用源码。上游版本的兼容性以本轮打包和实测为准。

| 直接运行依赖 | 锁定版本 | 许可与用途 |
| --- | --- | --- |
| @noble/hashes | 2.5.0 | MIT，单文件版增量摘要 |
| idb | 8.0.4 | ISC，曲库、歌词关联、分析缓存和统计 |
| lrc-kit | 1.2.1 | MIT，歌词时间解析 |
| lucide | 1.94.0 | ISC，控件图标，随包保留声明 |
| mediabunny | 1.66.8 | MPL-2.0，未修改库源码，[对应源码包](https://registry.npmjs.org/mediabunny/-/mediabunny-1.66.8.tgz) 地址同时写入分发页面 |
| music-metadata | 13.6.1 | MIT，本地音频元数据 |
| pleco-xa | 2.0.5 | MIT，色度与归一化互相关 |
| sortablejs | 1.15.7 | MIT，歌单和队列排序 |
