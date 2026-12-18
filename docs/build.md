# 从源码构建余韵

当前公开预览版为 0.2.7。只想使用播放器，可以直接从 [GitHub Releases](https://github.com/NPPOLIGHT/Reprise-Music/releases/tag/v0.2.7) 选择 Windows 便携包、Android 安装包或离线 HTML。下面的命令在项目根目录运行，输出路径以 0.2.7 源码为例。用其他版本时将目录中的版本号换成 package.json 中的值。

## 准备工具

- 所有版本共用 Node.js 22.18 以上、npm 和 Python 3。下面使用 Windows PowerShell，其他系统构建单文件页面时请使用 `npm` 和 `python3`。
- Windows 版需要 .NET Framework 的 x64 C# 编译器和 Python Pillow。首次构建时使用 NuGet 上固定版本的 WebView2 SDK，下载完成后脚本会核验 SHA-256。运行桌面端需要安装 [Microsoft Edge WebView2 运行时](https://developer.microsoft.com/microsoft-edge/webview2/)。
- Android 版使用 JDK 17、Android SDK Platform 36、Android SDK Build-Tools 36.0.0。设置 `JAVA_HOME` 指向 JDK 目录，设置 `ANDROID_HOME` 指向 SDK 目录。也可用 `ANDROID_SDK_ROOT`。参考 [Android 命令行构建工具](https://developer.android.com/build/building-cmdline)。

```powershell
git clone https://github.com/NPPOLIGHT/Reprise-Music.git
cd Reprise-Music
npm.cmd ci --ignore-scripts
npm.cmd run check
npm.cmd test
npm.cmd run build
```

`npm.cmd run build` 生成 `dist/0.2.7/Reprise.html`。HTML 已包含播放器、分析线程和三首原创试听曲，可以离线运行。源码中的 `assets/` 已提供音频，无须重做编曲。

## 打包 Windows、Android 与主题预览

先生成 HTML，再根据所需平台选择相应步骤。

```powershell
python -m pip install Pillow
python -X utf8 tools/windows.py
python -X utf8 tools/android.py
python -X utf8 tools/gallery.py dist/0.2.7/Reprise.html dist/0.2.7/余韵主题对比.html
```

| 本地输出 | 用途 |
| --- | --- |
| `dist/0.2.7/Windows/余韵.exe` | 直接运行。请与同目录的 DLL 一起保留 |
| `dist/0.2.7/Reprise-Windows-x64.zip` | 解压后运行 |
| `dist/0.2.7/Reprise-Android.apk` | Android 本地测试安装包 |
| `dist/0.2.7/余韵主题对比.html` | 桌面和手机视图联动。发行附件名为 `Reprise-Themes.html` |

Android 脚本会在本地生成或复用 `.cache/reprise-debug.keystore`。此密钥用于测试，仓库不含私钥。自行构建的 APK 签名通常与发布包不同，建议在隔离设备上安装。不要把密钥、账号资料、个人音乐库或播放器配置提交到仓库。

## 校验和重复构建

全部四种输出齐备后，可执行以下命令。第一条为全新目录创建校验表，只运行一次。第二条只读检查。脚本会核对页面一致性、Windows 压缩包、APK 签名与权限，以及许可声明。

```powershell
python -X utf8 tools/verify_release.py --create
python -X utf8 tools/verify_release.py
```

工具和测试会从 package.json 读取默认版本目录。本地校验表含 Windows 解压目录内的文件。GitHub Releases 的 `SHA256SUMS.txt` 按四个下载附件的名称列出校验值。自行构建的时间戳、签名及工具链可能不同，校验表用于核对同一份下载。

构建脚本会避免覆盖已有分发包。重复构建时可以使用新的输出目录，例如下列命令。

```powershell
npm.cmd run build -- build/candidate/Reprise.html
python -X utf8 tools/windows.py build/candidate
python -X utf8 tools/android.py build/candidate
python -X utf8 tools/gallery.py build/candidate/Reprise.html build/candidate/余韵主题对比.html
python -X utf8 tools/verify_release.py build/candidate --create
```

## 回归测试

浏览器测试需要本机 Microsoft Edge 与 Python Playwright。长录音和标签测试还使用 NumPy、SoundFile。`cover_cache.py` 直接从源码构建封面模块。其他播放器页面测试默认使用 `dist/0.2.7/Reprise.html`，可以在脚本名之后传入其他播放器 HTML 的相对路径。

```powershell
python -m pip install playwright Pillow numpy soundfile
python -X utf8 tests/albums.py
python -X utf8 tests/interface.py
python -X utf8 tests/playlist_view.py
python -X utf8 tests/playback_cache.py
python -X utf8 tests/audio_priority.py
python -X utf8 tests/playback_commands.py
python -X utf8 tests/narrow_controls.py
python -X utf8 tests/cover_independent_playback.py
python -X utf8 tests/editor_review.py
python -X utf8 tests/cover_cache.py
python -X utf8 tests/ribbon.py
python -X utf8 tests/browser.py --layouts
python -X utf8 tests/panels.py
python -X utf8 tests/experience.py
python -X utf8 tests/resume.py
python -X utf8 tests/scan_library.py
python -X utf8 tests/local_workflows.py
python -X utf8 tests/large_audio.py
```

Windows 本机测试使用已打包的 EXE，默认读取 `dist/0.2.7/Windows/余韵.exe`，也可传入其他 EXE 路径。`python -X utf8 tests/windows_playback.py` 在 `output/playwright` 下建立隔离配置，自动生成 163 个音频文件，在持续滚动和图片请求无响应时，检查实际输出信号、跨段进度和单击关闭。测试后移除生成的音源和授权列表，WebView2 的独立配置留在脚本打印的位置。

专辑测试用仓库中的原创试听曲在内存中构造 MP3 和 FLAC 两种测试容器，不需要账号、第三方音乐或联网查询。长音频测试需要约 540 MiB 临时磁盘空间，使用自行合成的输入。`tests/android_probe.py` 用于构建独立的 Android 媒体浏览与小组件测试客户端，具体限制见 [Android 测试记录](verification-0.2.0.md)。Android 音频焦点的独立测试见 [JVM 回归说明](research-027-native.md)。参见[0.2.7 的播放控制和负载测试](research-0.2.7.md)、[0.2.6 的音频输出和窗口响应验证](research-0.2.6.md)、[0.2.5 的加载和编辑器验证记录](research-0.2.5.md)、[0.2.4 的功能与验证记录](research-0.2.4.md)和[0.2.3 的验证记录](verification-0.2.3.md)。
