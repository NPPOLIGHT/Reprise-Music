# 0.1.0 构建与验证

验证于 2026-12-17，环境为 Windows 10 x64、Microsoft Edge 142、WebView2 138 和 Android 16 x86_64 模拟器（系统 WebView 133）。测试采用隔离配置、原创试听曲和专门生成的音频文件，没有扫描用户曲库。

## 重建

源码入口包括 `src/main.ts`、`src/app.ts`、`src/worker.ts` 和 `platform` 下的两个宿主。已提交到工作区的三首样曲可直接打包。只有重做编曲时才需要 NumPy、SciPy、SoundFile 以及支持 MP3 写入的 libsndfile。

Windows 环境使用 Node.js 22.18 以上、Python 3、Pillow 和 .NET Framework 的 x64 C# 编译器。首次构建 Windows 版时，脚本可以从 NuGet 下载固定版本 WebView2 开发文件并核对 SHA-256。运行播放器需要 WebView2 运行时。

Android 构建使用 JDK 17、Android SDK Platform 36 和 Build Tools 36.0.0，建议将 JAVA_HOME 和 ANDROID_HOME 指向对应安装目录。本机也保留了本项目所需的独立构建缓存，优先读取已设置的环境变量。工具不会替用户接受额外的 SDK 协议。

在项目根目录执行以下命令。选择一个尚未使用的输出路径，以免覆盖当前版本。

```powershell
npm.cmd install --ignore-scripts
npm.cmd run check
npm.cmd test
npm.cmd run build -- build/candidate1/Reprise.html
python -X utf8 tools/windows.py build/candidate1
python -X utf8 tools/android.py build/candidate1
python -X utf8 tools/gallery.py build/candidate1/Reprise.html build/candidate1/gallery.html
```

桌面播放器、APK 和独立 HTML 使用同一份播放器页面。Android 脚本会在本机构建缓存生成或复用调试密钥，仅用于测试。不要提交密钥或拿它签署商店正式版。Windows 便携包保留 WebView2 的许可证与声明。

## 可重复运行的测试

以下两项需要 Python Playwright 和可用的 Microsoft Edge。会启动静音的隔离浏览器，测试实际 Web Audio 信号，不改变系统音量。

```powershell
python -X utf8 tests/browser.py dist/Reprise.html --layouts
python -X utf8 tests/resume.py dist/Reprise.html
```

| 测试 | 本次结果 |
| --- | --- |
| TypeScript 和 Node 单元测试 | 类型检查通过，12 组全部通过。包括采样率转换、非法标记、短曲、反相声道、已知乐句、静音和噪声、跨日统计与定时 |
| 离线音频渲染 | 22.05、32、44.1、48、96 kHz，分别用原始衔接和 18 毫秒过渡渲染 10 组双声道输出。与独立索引读取的目标信号相比，没有超过 0.00001 的偏差。撤回后原始缓冲一致 |
| 非整块起止位置 | 另测 4 个采样率各 36 组，共比较 7,923,600 个输出采样，超差数为 0。修复了部分 44.1 kHz 边界把下一帧读入循环的问题 |
| 界面与离线运行 | 5 种主题 × 7 种窗口大小，主要控件均可点击。独立文件播放、搜索、喜欢、切曲、试听、保存、恢复、改名重开、损坏导入和统计测试通过，未请求 HTTP(S) 资源 |
| 文件兼容性 | MP3、WAV、FLAC 和 Ogg Vorbis 样本可解码。测试 WAV 读取到 2 至 9 秒，带 LOOPSTART 与 LOOPLENGTH 的 FLAC 读取到 3 至 8 秒。源文件哈希未变化 |
| Windows 便携版 | 实际启动 EXE 并用独立配置读取本机测试列表。125% 显示缩放下复核列表、保存按钮和播放控件。倒计时后暂停、可选退出、再打开时统计恢复、听完尾奏后停止均通过 |
| 统计核对 | 12 秒测试曲，前 9 秒放完后从 2 秒继续。约 47 秒时为 1 首、6 次回跳。听完本轮后累计时长继续增加，回跳数不增加 |
| Android 真正的包测试 | APK 通过 v2、v3 签名检测并在模拟器安装启动。系统选择器、持续读取授权、重启后恢复、微调两端、取消恢复自动和保存恢复自动均验证 |
| 后台播放 | 锁屏状态下用系统媒体会话暂停、恢复、下一首、上一首。定时结束重新播放后又连续锁屏超过 5 分钟，同时检查前台服务、系统音频流和音频分析节点的非零输出 |
| 混音 | 用模拟器内另一个系统播放器播放音频。普通模式遇到临时焦点丢失时暂停，对方结束后恢复。开启同时播放时两个输出流均为 started，余韵实际输出非零 |
| 定时复测 | 修复了部分移动 WebView 在渐弱后将增益留在 0 的情况。验证倒计时、锁屏到期、退出活动、暂停后设备流停止，以及重放与切曲时信号恢复 |
| 发布包一致性 | 已验证独立 HTML 与 APK 内页面、Windows EXE 内嵌页面一致。ZIP 内各文件和可直接运行的目录一致。分发文件的校验值见 dist/SHA256SUMS.txt |

## 自动选点的实际边界

原创三首样曲均找到了预期周期。额外用 [librosa 示例音频目录](https://github.com/librosa/librosa/tree/main/librosa/util/example_data) 的五个样本进行只读内存测试，按随包登记的 SHA-256 验证，不随应用分发。

- Kevin MacLeod 的《Vibe Ace》识别到长重复段并通过强匹配。
- Karissa Hobbs 的《Let's Go Fishin'》给出候选，但自动跳段条件没有通过。
- Kevin MacLeod 演奏的《糖梅仙子之舞》、US Army Strings 演奏的《匈牙利舞曲第五号》没有强匹配。Mihai Sorohan 的短小号片段低于 7 秒自动寻环下限。

这些检查能证明特定输入下的选点、播放边界和状态管理。没有给任何曲目作主观无缝听感保证。模拟器测试没有覆盖品牌手机的激进省电、实际扬声器、蓝牙耳机、来电或长期整夜播放。应用内统计反映本机播放，不能判断是否有人实际听见。
