# 余韵 Reprise 0.2.0 构建与验证

2026-12-17。使用 Windows 10 x64、Edge 142、WebView2 138、Android 16 x86_64 模拟器和系统 WebView 133。浏览器、桌面程序和 Android 使用隔离测试数据。测试音频由项目原创曲目和程序生成的波形组成。测试没有访问个人曲库或改变宿主机系统音量。

[使用说明](../README.md) · [调研与许可](research-0.2.0.md) · [最新构建说明](build.md) · [0.1.0 历史记录](verification.md)

## 重建一份独立候选包

- Node.js 22.18 以上，Python 3，Pillow，Windows 的 .NET Framework x64 C# 编译器。本机用 Node.js 24.18.1 和 Python 3.14.2。Windows 脚本首次构建时可从 NuGet 取固定版本的 WebView2 开发文件并核对摘要。运行需要 WebView2 运行时。
- Android 使用 JDK 17、Android SDK Platform 36 和 Build Tools 36.0.0。脚本查找 JAVA_HOME 和 ANDROID_HOME，未设置时可用项目的独立构建缓存。Android 构建复用或创建本机测试密钥。请勿公开密钥。换密钥后，旧安装不能直接用新包覆盖。
- 新目录可防止误改已分发的文件。下面的命令适用于项目根目录，第一次安装依赖和部分开发工具时可能访问软件源。已安装的环境可略过安装步骤。

```powershell
npm.cmd install --ignore-scripts
npm.cmd run check
npm.cmd test
npm.cmd run build -- build/candidate/Reprise.html
python -X utf8 tools/windows.py build/candidate
python -X utf8 tools/android.py build/candidate
python -X utf8 tools/gallery.py build/candidate/Reprise.html build/candidate/余韵主题对比.html
python -X utf8 tools/verify_release.py build/candidate --create
```

`--create` 仅用于为全新输出建立首份校验表，拒绝覆盖已有清单。复查当前分发包可运行下面的只读指令。对照上次测试包的签名证书时使用 `--previous-apk`。

```powershell
python -X utf8 tools/verify_release.py --previous-apk dist/Reprise-Android.apk
```

本次 APK 的 versionCode 从 2 升至 3，两版证书一致。v2、v3 签名验证通过。清单只请求前台服务和媒体播放前台服务权限，含小组件及车载描述。独立 HTML、预览页嵌入的程序、Windows EXE 和 APK 中的播放器一致。ZIP 中 6 个文件与 Windows 目录逐字节一致。共验证 10 个分发文件和生产依赖许可。测试客户端没有打进播放器。

## 可重复运行的回归检查

需要本地 Edge 和 Python Playwright。长音频与标签测试还用到 NumPy 和 SoundFile。此处使用 Playwright 1.59、NumPy 2.4.4、SoundFile 0.13.1。默认检查 `dist/0.2.0/Reprise.html`，也可以在脚本名后传入其他播放器页面路径。

```powershell
npm.cmd run check
npm.cmd test
python -X utf8 tests/browser.py --layouts
python -X utf8 tests/panels.py
python -X utf8 tests/scan_library.py
python -X utf8 tests/resume.py
python -X utf8 tests/experience.py
python -X utf8 tests/local_workflows.py
python -X utf8 tests/large_audio.py
```

| 覆盖 | 本次观察 |
| --- | --- |
| TypeScript 和 Node | 类型检查通过，23 组测试全部通过。覆盖自动选点、无效标记、静音、反相声道、采样率转换、有限回跳、原尾奏、跨日统计、队列、迁移与回滚、时间偏移、ReplayGain、日夜切换和 CSV 转义 |
| 普通循环 PCM | 22.05、32、44.1、48 和 96 kHz 共 10 组双声道渲染，检查原始接缝和淡化。另测非整块边界 7,923,600 个输出采样，误差超过 0.00001 的数量为 0 |
| 有限回跳与分段 PCM | 32、44.1、48 和 96 kHz。完整缓冲、分段调度各 8 组，对照无淡化与 13 毫秒淡化。专门将 A 前的预读和 B 前的尾部安排跨页，加入源素材突变。16 组均无超过阈值的采样。检查最后一轮回到原尾部，正常播放无需等待 UI 计时器触发接缝 |
| 界面 | 五主题 × 七种视口检查主要控件的可见性和命中位置。另用五主题 × 六种视口 × 十三个界面状态检查打开后的面板、按钮和输入框边界。包含 320 像素宽、手机横屏和桌面窗口。没有发现越界 |
| 动态与离线 | 五主题双端预览能切换。播放时按钮沿边星点的位置和明暗持续变化，暂停后移除。同一播放按钮中心的三次采样均为 RGB (61, 61, 62)。浏览器端到端脚本没有观察到外部 HTTP 或 HTTPS 请求，未出现页面异常 |
| 播放和定时 | 正常播放、试听返回、取消和保存、恢复自动、三首示例周期、文件标记与损坏导入均通过。定时立即暂停与渐弱，检查停止后音频上下文挂起、分析器归零、再次播放和上下曲恢复非零信号 |
| 增量索引 | 在浏览器内用 16 个目录的 512 个临时 WAV 计数。首次计算 512 份完整摘要，原样再扫为 0。改名 1 首、修改 1 首、新增 1 首、断开 1 首，只读取前 3 项计算摘要。原文件重连后复用其摘要 |
| 歌单和迁移 | 两个隔离配置之间按内容匹配改名歌曲。批量操作、拖动排序、下一首、随机历史、重开队列、M3U8 导入导出、JSON 冲突预览、取消、逐项合并和存储失败回滚均通过。重连前连续两次离线重开，可恢复位置和剩余次数 |
| 歌词和音效 | 在内存中构造含 Vorbis 注释的双声道 FLAC。识别 0.5 至 4.5 秒文件标记和内嵌歌词。回跳后从第二句回到第一句，盲听保留正式歌词位置和播放状态。单曲、专辑增益分别读取 −4 dB、−7 dB，验证五段 EQ 和恢复平直 |
| 统计与隐私 | 写入两个测试日的 17 秒和 25 秒记录。两日合计 42 秒，按歌手可合并。仅导出第一天后清除这一天，第二天仍保留 25 秒。「本次定时不计入排行和最近播放」期间换歌，已有时长、曲目和最近播放不变 |
| 长音频 | 用 90 分钟单声道 WAV、25 分钟立体声 WAV、26 分 41 秒 FLAC、22 分 10 秒 MP3 检查播放、跳转和信号。16 次快速切换、15 次跳转后，实际越过 89:58 的 B 回到 61:40.500 附近，剩余 1 次。整个过程未调用整曲 decodeAudioData。再次打开相同长曲复用首尾分析，源文件校验值未变 |

`tests/large_audio.py` 默认生成约 540 MiB 的测试文件，读回摘要一致后清理自己创建的文件。也支持 `--fixtures` 指向同名专用测试集，此时保持该目录的内容不变。90 分钟用例检查特定位置与接缝，未连续播满 90 分钟。

## 两端宿主与迁移实测

### Windows

在独立 LOCALAPPDATA 和 WebView2 数据目录运行真实 EXE。初次索引、7 首未变刷新、模拟添加 1 首和移动改名 1 首后显示「未变 6、新增 1、重连 1」。临时断开测试目录后 8 首都标成离线。用最终版本在离线状态下重新打开，再接回目录并点刷新，原 8 首队列、约 0.681 秒的位置、3 次剩余回跳和同名 LRC 恢复，播放器保持暂停。另核对喜欢、1.2 至 7.8 秒手动接点、长 FLAC、桌面歌词、托盘、系统媒体命令、托盘热键消息和本地保存对话框。

### Windows 至 Android

使用临时测试文件。Windows 的「新名字.wav」和 Android 的「Demo.wav」内容相同。Android 系统文件选择器授权本地子目录后，恢复了 3 首歌曲和歌词。先导入带「旅行 · 主段」的配置，读回 3.1 至 7.65 秒和 2 次回跳，回跳统计从 24 增至 26，最后播放原尾奏并停止。再导入 Windows 原生导出的设置，预览显示一项歌曲冲突，合并后两组方案都在。最终 APK 覆盖安装后仍能读取两组方案。

### Android 后台、音频焦点和外部控制

- 在隔离的 Android 16 模拟器上用系统媒体会话检查上下曲、暂停和播放。临时焦点丢失与模拟来电时暂停，焦点恢复后继续。打开同时播放后，余韵与另一系统播放器出现两个 started 流，余韵音频分析器有非零输出。还测了定时结束、退出后通过小组件恢复。
- `python -X utf8 tests/android_probe.py` 只构建独立测试 APK。它使用与本地测试包相同的证书。隔离环境中的 Widget Host 绑定小组件，MediaBrowser 客户端订阅本地音乐、喜欢和试听集，调用按媒体 ID 播放、切歌和暂停。验证的是系统接口，未连接实体车机。
- 最终 APK 在模拟器锁屏下从头播放一首 26 分 41 秒的 48 kHz FLAC，启用低功耗外观和混音。自动分析选取第 33,990 帧为 A、第 76,688,133 帧为 B，即约 0.708 秒和 26 分 37.669 秒。保持锁屏，未手动拖动，实际越过 B 后回到 A，回跳统计从 0 增至 1。约 5 秒一次的保存位置从 1,596.078 秒变为 4.114 秒。接点前后 344 次分析器峰值采样在 0.208 至 0.228 之间，页面保持隐藏，系统为 Asleep，前台服务、通知和 AAudio 流均正常。抽样能证实这些时点有输出，不能判断主观听感或排除任意两次抽样之间的短暂异常。
- 复查最终安装包的媒体浏览服务，根节点返回 3 个分组，客户端按媒体 ID 播放《潮汐之外》。小组件切到《玻璃花房》。锁屏下通过系统媒体会话执行暂停、播放、上一首、暂停，曲目和状态均如预期，最后音频流停止。模拟器冷启动后另做了对照。亮屏时用 input keyevent 发送播放和暂停键均通过。屏幕休眠后，InputDispatcher 日志显示系统因无聚焦窗口而丢弃普通注入按键。改由 cmd media_session dispatch 发送相同媒体动作，锁屏下重复播放和暂停均通过。此项验证限于媒体会话，不代表外接遥控器的按键兼容性。
- 模拟器的耳机开关事件未产生系统音频路由变化。参考 [Android 测试命令](https://developer.android.com/studio/test/command-line) 和 [Media3 的播放控制](https://github.com/androidx/media/blob/release/libraries/exoplayer/src/main/java/androidx/media3/exoplayer/ExoPlayerImpl.java)，用同签名的独立 HeadsetProbe 在测试进程内调用余韵自己的断开事件接收器。播放时发送无关事件，音乐继续。模拟 ACTION_AUDIO_BECOMING_NOISY 回调，播放器暂停，系统不再报告音乐活动。用两个虚拟输出名称验证独立音量和均衡器恢复，未更改系统音量。这只覆盖应用收到事件后的逻辑。
- 耳机逻辑检查需要隔离模拟器同时安装播放器和上述测试客户端。在这个模拟器中可执行 `adb shell am instrument -w local.reprise.testclient/.HeadsetProbe`。它会启动播放并切换测试偏好，不应对日常手机配置执行。

## 结论适用范围

接缝对照衡量采样时序和波形一致性。没有用个人歌曲做主观听感实验，快节奏、现场变速和不同歌词仍需按实际音乐判断。模拟器的电源状态为 AC 供电，电池统计无法代表手机续航。本次不包含用户手机整夜实测、实体蓝牙耳机、车机配对、应用商店审核或厂商后台限制的验证。
