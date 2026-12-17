# 自然单曲循环的调研和决策

调研日期为 2026-12-17。目标是本地播放一首歌，第一遍从开头到 B，之后只重复 [A, B)。用户听多种曲风，希望有游戏配乐的连续感。最顺的两小节未必是最想反复听的主体。

## 播放器和分析方法

| 参考 | 可借鉴或复用的部分 | 本次取舍 |
| --- | --- | --- |
| [Seamless Loop Music](https://github.com/CPUrising/seamless-loop-music) 与 [SeamlessLoopMobile](https://github.com/CPUrising/SeamlessLoopMobile) | MIT。专门做游戏配乐，桌面版使用 NAudio，Android 版使用 Oboe，支持自动寻环、双向对齐、接点试听 | 最接近目标的成品，可先体验。借鉴试听和微调方式。首版希望两端对相同解码结果执行同样逻辑，暂不分叉维护两套界面和引擎 |
| [PyMusicLooper](https://github.com/arkrow/PyMusicLooper) 和[分析源码](https://github.com/arkrow/PyMusicLooper/blob/master/pymusiclooper/analysis.py) | MIT。由多个接点供人试听，比较音高分布、局部音量和接缝两侧，支持最短长度和标签 | 参考评估方式。Python 音频分析栈更适合离线对照，在手机上打包和启动成本较高 |
| [Namida](https://github.com/namidaco/namida) 与 [Remixatron](https://github.com/drensin/Remixatron) | 前者提供节拍交叉淡化和按曲偏好，后者在相似节拍间选择路线 | 借鉴按曲设置，保持原曲顺序，首次只有一对返回点。没有引入这两者的源码 |
| [Pleco-Xa](https://github.com/pleco-xa/pleco-xa) | MIT，含 ISC 声明。浏览器内可复用色度谱和归一化互相关 | 直接使用其特征和比对函数。锁定版本并以已知周期测试。长主体的候选范围、保守回退和多声道复核由本项目处理 |
| [vgmstream](https://github.com/vgmstream/vgmstream) 与 [AutoLooper](https://github.com/YoshimiKudo/AutoLooper) | 支持游戏音乐内置循环点，包含 WAV smpl、Vorbis 注释等 | 支持常用的向前循环。优先采纳可信标记，明确样本单位。暂不引入整套游戏专有格式解码器 |

验证 Pleco-Xa 2.0.5 的原始策略时，用 8 kHz 合成 32 秒音符，前 4 秒为均匀脉冲，后面有 20 秒主体及 8 秒复现。recurrence 给出 0 到 2 秒，fast 给出 8.192 到 20.48 秒（置信度 0），precise 未找到候选。这是一个说明短循环和音乐主体有区别的反例，不能用它估计在用户曲库上的成功率。

## 可复用的组件

- [music-metadata](https://github.com/Borewit/music-metadata) 可直接从本地 Blob 读标签和封面。补充只读的 WAV smpl 解析。封面不会发往外部服务。
- [Web Audio](https://developer.mozilla.org/en-US/docs/Web/API/AudioBufferSourceNode) 支持在音频时钟上重复缓冲区间，无需在界面轮询中 seek。[整曲解码](https://developer.mozilla.org/en-US/docs/Web/API/BaseAudioContext/decodeAudioData) 有内存代价，且会重采样，保存位置时必须带上采样率。
- [Audacity 的过零说明](https://manual.audacityteam.org/man/select_menu_at_zero_crossings.html) 提醒双声道未必同时过零。[Fink、Holters、Zölzer 的交叉淡化研究](https://www.hsu-hh.de/ant/wp-content/uploads/sites/699/2017/10/Fink-Holters-Z%C3%B6lzer-2016-Signal-matched-power-complementary-cross-fading-and-dry-wet-mixing.pdf) 说明淡化增益应考虑相关性。此处用短过渡降低突变，限制增益，不尝试修复完全不同的和声或歌词。
- 比较了 [WaveSurfer](https://github.com/katspaugh/wavesurfer.js)、[Tone.js](https://github.com/Tonejs/Tone.js) 和 [ZzFXM](https://github.com/keithclark/ZzFXM)。这里只需一条波形、两个可调接点和原创试听曲。采用 Canvas 画已有缓冲的峰值、原生音频时钟执行循环，避免引入另一套播放及解码状态。图标复用 [Lucide](https://github.com/lucide-icons/lucide)，[esbuild](https://github.com/evanw/esbuild) 将运行依赖内联以便离线使用。
- 比较了 [Capacitor](https://github.com/ionic-team/capacitor)、[WebView2Samples](https://github.com/MicrosoftEdge/WebView2Samples) 和 [Android 本地内容加载指南](https://developer.android.com/develop/ui/views/layout/webapps/load-local-content)。系统文件选择和本地页面使用两个轻量宿主。[Android 后台播放](https://developer.android.com/media/media3/session/background-playback) 已接入系统服务。后续可评估 [Oboe](https://github.com/google/oboe) 和 [miniaudio](https://github.com/mackron/miniaudio) 用于低内存设备和长音频的成本。

## 两端界面和按曲偏好

- 查看了[网易云音乐桌面端界面](https://www.rayks.com/article/wyyyy3-0.html)和[移动端播放页](https://www.mockplus.cn/blog/post/1511)，以及 [Cloudy](https://github.com/nya-owo/cloudy)、[PonyMusic](https://github.com/wangchenyan/ponymusic) 和 [remusic](https://github.com/aa112901/remusic)。仅借鉴熟悉的操作顺序。桌面用左侧导航、歌曲列表和底栏，手机用迷你播放器和黑胶播放页。保留原创图标组合、歌名与唱片封面，省去在线账号和社交操作。
- 云白方案用纸白、浅灰和单一红色组织音乐库。进入播放页后，封面成为黑胶唱片中心，播放时唱片旋转、暂停时停下。点“自定义循环”用[原生对话框](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/dialog)单独编辑。播放游标在真实波形上移动，拖动标记显示时间，先试听再保存，取消不落盘。
- 对照了 [WaveSurfer 的静音示例](https://github.com/katspaugh/wavesurfer.js/blob/main/examples/silence.js)。没有可靠长乐句时只检查两端连续低电平，保留呼吸和短停顿。中间安静段不动。
- 比较 [browser-fs-access](https://github.com/GoogleChromeLabs/browser-fs-access)、[idb-keyval](https://github.com/jakearchibald/idb-keyval) 和[系统文件选择](https://developer.android.com/training/data-storage/shared/documents)。用户点选文件，避免扫描全盘和静默复制整首歌。按文件内容摘要存储独立循环设置，即使换文件名也能还原。

## 听感、实现和限制

- 第一遍播放 [0, B)，接下来播放 [A, B)。统一使用整数采样帧。编辑器显示毫秒，存储时保留原始解码采样率。WAV 的 smpl 末帧包含在循环内，读入时转成不含末帧的 B。
- 搜索时取低采样率副本，分块提取随时间变化的 12 维色度特征，配合响度和高频能量比找较长的相同乐句。优先比较 A 和 B 后面将要发生的音乐。这样 A 前的独立前奏不会干扰整段匹配。为避免反复截出一个鼓点，搜索间隔至少约占总长 38%，并至少为 4 秒。短于 7 秒的文件不强行寻环。
- 原始采样率下复核声道相关性，短窗口与 1.8 秒左右的延续都足够相似才自动启用。受压缩、变速、重新演唱和声道布局影响，可能只显示候选或改用保守方案。阈值是本版经验值，尚未通过大规模曲库主观标注校准。
- 短混合把 B 前的末段接向 A 前的对应采样，再从 A 的第一帧开始。把音头完整留下，避免普通重叠淡化缩短每轮时长。当 A 之前没有素材时不启用混合。原始数据只在解码内存中临时覆盖，可完整还原。
- 参考 [Chromium 的 Web Audio 播放实现](https://github.com/chromium/chromium/blob/main/third_party/blink/renderer/modules/webaudio/audio_buffer_source_handler.cc) 和实测输出，只在帧号换算秒数无法精确往返时，向区间内修正极小的浮点误差，避免把 B 后面的采样带进来。

## 定时、统计和 Android 播放

| 调研 | 实际决策 |
| --- | --- |
| [LogaRhythm](https://github.com/Yasinjahantigh/LogaRhythm-Android) 的睡眠定时和 [Sazanami](https://github.com/rsgarrido/sazanami) 的按时段排行 | 借鉴倒计时与分时段收听。用独立的 Web Audio 增益控制定时渐弱，结束后恢复通路，不动系统或用户音量 |
| [SeamlessLoopMobile](https://github.com/CPUrising/SeamlessLoopMobile) 的收听时长和 [idb](https://github.com/jakearchibald/idb) | 复用 ISC 的 idb，按本地日期和歌曲摘要在 IndexedDB 里合并时长。跨午夜拆分。按真实跨过 B 的次数计回跳。试听、应用内静音、暂停、跳过的区间不计时 |
| [Android 媒体示例](https://github.com/android/media-samples)、[媒体会话](https://developer.android.com/reference/android/media/session/MediaSession) 与 [mediaPlayback 前台服务](https://developer.android.com/develop/background-work/services/fgs/service-types#media) | 用系统 MediaSession 和 MediaStyle 通知控制同一个 Web Audio 实例。Activity 与播放服务共用宿主，避免前后台交接时重开解码器。未引入第二套 ExoPlayer 时间线 |
| [音频焦点](https://developer.android.com/media/optimize/audio-focus)、[系统返回手势](https://developer.android.com/guide/navigation/custom-back/predictive-back-gesture) 和 [WebView 消息通道的安全注意事项](https://developer.android.com/privacy-and-security/risks/insecure-webview-native-bridges) | 普通模式用 AudioFocusRequest，混音时主动放弃焦点。仅向本机固定来源的打包页面传递消息端口，不开放通用原生对象。应用没有 INTERNET 权限，不申请绕过厂商电池策略 |

## 主题和音频可视化

- [Retro Music Player](https://github.com/RetroMusicPlayer/RetroMusicPlayer) 与 [SPlayer](https://github.com/SPlayer-Dev/SPlayer) 提供过多主题和封面驱动设计参考。余韵提供云白、夜航、唱片店、素线和光谱，用户选定光谱为默认。光谱改为近黑色底和银白星尘，独立亮度控制，只有按钮边缘承载彩色流光和星点。
- 参考 [audioMotion](https://github.com/hvianna/audioMotion-analyzer) 和 [SiriWave](https://github.com/kopiro/siriwave)，使用浏览器内建的 [AnalyserNode](https://developer.mozilla.org/en-US/docs/Web/API/AnalyserNode) 做 2048 点 FFT 和时域能量估计，生成 48 个频带。低频影响扩张和速度，高频触发短星芒。显示端只取样，不串入额外的音效处理。
- 参考 [Liquid Glass UI](https://github.com/instancho/liquid-glass-ui)、[tsParticles](https://github.com/tsparticles/tsparticles) 的闪烁组件、[Sparticles](https://github.com/simeydotme/sparticles) 和 [Cosmos](https://github.com/Eluvade/cosmos)。用 CSS 遮罩限定光带，在圆角边沿以 Web Animations API 播放星芒。背景和封面在本地绘制，背景仅在切主题或尺寸变化时重绘，不需要持续运行 WebGL 粒子引擎。
- 凡未列入实际依赖的项目都仅用作产品和技术调研。随包许可在 HTML 的 notices 模板与 Windows 目录的许可文件中。
