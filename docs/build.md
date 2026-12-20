# 从源码构建余韵 1.0.0

直接使用播放器请前往 [1.0.0 正式版下载页](https://github.com/NPPOLIGHT/Reprise-Music/releases/tag/v1.0.0)。下面的步骤适用于这一版的源码。三个平台入口共用离线页面，建议先生成并检查 HTML，再打包所需平台。

## 生成单文件播放器

需要 Node.js 22.18 或更高版本、npm 和 Python 3，建议使用 Python 3.11 或更高版本。以下命令使用 Windows PowerShell。其他系统生成 HTML 时请使用 `npm`，并确保 `python3` 可执行。首次安装依赖需要联网。

```powershell
git clone --branch v1.0.0 --depth 1 https://github.com/NPPOLIGHT/Reprise-Music.git
Set-Location Reprise-Music
npm.cmd ci --ignore-scripts
npm.cmd run check
npm.cmd test
npm.cmd run build
```

如果使用 GitHub 的源码压缩包，解压后在含 `package.json` 的目录从 `npm.cmd ci --ignore-scripts` 开始。脚本从 `package.json` 读取版本号，生成 `dist/1.0.0/Reprise.html`。页面内已包含播放器、分析线程和许可声明，可保存到本地用较新的 Edge 或 Chrome 打开。仓库中用于回归的音频不会打进播放器。

**公开构建请保持 `REPRISE_AV3A_WASM` 未设置。** 默认构建不包含可选解码器及其参考模型，也不会自动加载先前构建的 WASM 文件。下面的 Windows 和 Android 脚本会直接嵌入相应目录里的 HTML。

## Windows x64 便携包

在 Windows 上使用 .NET Framework 的 x64 C# 编译器和 Python Pillow。脚本从 NuGet 下载固定版本的 WebView2 SDK，校验 SHA-256 后缓存。运行桌面程序需要 .NET Framework 4.6.2 或更高版本和 [WebView2 运行时](https://developer.microsoft.com/microsoft-edge/webview2/)。[微软的分发说明](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/distribution)介绍了运行时检查与安装。

```powershell
python -m pip install Pillow
python -B -X utf8 tools/windows.py
```

本地入口为 `dist/1.0.0/Windows/余韵.exe`，分发包为 `dist/1.0.0/Reprise-Windows-x64.zip`。请保留 EXE 同目录的 DLL 和许可文件。产品版本为 1.0.0，程序集版本为 1.0.0.20。脚本不为 EXE 添加发布者签名。

## Android 安装包

准备 JDK 17、Android SDK Platform 36 和 Android SDK Build-Tools 36.0.0。将 `JAVA_HOME` 指向 JDK 目录，`ANDROID_HOME` 指向 SDK 目录，脚本也识别 `ANDROID_SDK_ROOT`。可用 [Android Studio 的 SDK Manager](https://developer.android.com/studio/intro/update) 安装相应组件。

```powershell
python -B -X utf8 tools/android.py
```

生成 `dist/1.0.0/Reprise-Android.apk`。包名为 `local.reprise.player`，版本名为 1.0.0，版本代码为 37。最低系统版本为 Android 8.0（API 26），目标 API 为 36。扫描共享音乐时会申请读取权限，Android 13 起使用[音频媒体权限](https://developer.android.com/about/versions/13/behavior-changes-13#granular-media-permissions)。也可直接用系统文件选择器授权。应用声明前台媒体服务权限，未声明联网权限。

脚本在本地生成或复用 `.cache/reprise-debug.keystore`。这是本地测试签名，私钥不在仓库里。自行构建的 APK 通常不能覆盖 GitHub 上的安装包，建议使用独立测试设备或模拟器。升级前请核对[签名证书](https://developer.android.com/studio/publish/app-signing)和[版本代码](https://developer.android.com/studio/publish/versioning)。Android 通常会阻止直接降级。请勿提交密钥或个人配置。

## 主题对比页与发布校验

生成主题对比页只需要上面的播放器 HTML。完成全部平台打包后，再执行校验命令。校验 APK 需要 Android 构建工具和 JDK。

```powershell
python -B -X utf8 tools/gallery.py dist/1.0.0/Reprise.html dist/1.0.0/余韵主题对比.html
python -B -X utf8 tools/verify_release.py --create
python -B -X utf8 tools/verify_release.py
```

`--create` 仅用于首次生成本地校验表。后续检查省略它。脚本核对 HTML、主题页、Windows EXE 与 ZIP、APK 内嵌页面、签名、版本、权限和许可声明。可以附加 `--previous-apk` 并传入旧 APK 路径，检查签名是否相同和版本代码是否递增。

本地校验表包含 Windows 解压目录。GitHub 的 [SHA256SUMS.txt](https://github.com/NPPOLIGHT/Reprise-Music/releases/download/v1.0.0/SHA256SUMS.txt) 使用下载附件名，其中主题页为 `Reprise-Themes.html`。签名、时间戳和工具链都可能影响自行构建的摘要。核对下载包时可在下载目录运行下列命令，把结果与校验表中同名文件的 SHA-256 逐项比较。只下载一个安装包时，保留命令末尾对应的文件名即可。

```powershell
python -c "import hashlib, pathlib, sys; [print(hashlib.sha256(pathlib.Path(f).read_bytes()).hexdigest(), f) for f in sys.argv[1:]]" Reprise-Windows-x64.zip Reprise-Android.apk
```

构建脚本会保护已有制品。重复打包时，可以在仓库内选一个未使用的输出目录，保持各步骤的路径一致。

```powershell
npm.cmd run build -- build/candidate/Reprise.html
python -B -X utf8 tools/windows.py build/candidate
python -B -X utf8 tools/android.py build/candidate
python -B -X utf8 tools/gallery.py build/candidate/Reprise.html build/candidate/余韵主题对比.html
python -B -X utf8 tools/verify_release.py build/candidate --create
```

## 可选的本地 AV3A 构建

公开下载包无法直接播放仅含 AV3A 音轨的文件。若文件另有可用的兼容音轨，播放器会尝试使用它。

仓库提供[构建脚本与适配源码](../codec/av3a/)，上游解码代码固定到 [avs3a-rust 的指定提交](https://github.com/1254qwer/avs3a-rust/tree/c3dee09e746ce35fef288ce185007f69f9aec14d)。[上游参考数据说明](https://github.com/1254qwer/avs3a-rust/blob/c3dee09e746ce35fef288ce185007f69f9aec14d/assets/README.md)单独说明了模型适用的许可。余韵的 MIT 许可不额外授予这些数据的再分发权。使用前请查看[第三方声明](../codec/av3a/THIRD_PARTY.txt)及 [KEMAR 的数据与署名说明](https://sound.media.mit.edu/resources/KEMAR.html)。

如已确认本地使用范围，可另用 Python 3.11 及以上、Rust 1.96、Cargo 和 `wasm32-unknown-unknown` 目标构建。脚本会获取并核对指定上游源码、参考数据和锁定依赖，输出 `build/av3a/reprise_av3a.wasm`。下例只给单次构建进程传入模块路径，输出到单独目录。

```powershell
rustup target add wasm32-unknown-unknown
python -B -X utf8 codec/av3a/build.py
python -B -X utf8 -c "import os, pathlib, subprocess; wasm = pathlib.Path('build/av3a/reprise_av3a.wasm').resolve(strict=True); subprocess.run(['node', 'tools/build.mjs', 'build/local-av3a/Reprise.html'], env=dict(os.environ, REPRISE_AV3A_WASM=str(wasm)), check=True)"
```

## 回归测试

`npm.cmd test` 执行 Node 测试。浏览器回归另需 Microsoft Edge、Playwright、Pillow、NumPy 和 SoundFile。以下是常用检查，在已生成默认 HTML 后按需执行。

```powershell
python -m pip install playwright Pillow numpy soundfile
python -B -X utf8 tests/browser.py --layouts
python -B -X utf8 tests/editor_review.py
python -B -X utf8 tests/tier_editor.py
python -B -X utf8 tests/mobile_precision.py
python -B -X utf8 tests/desktop_precision.py
python -B -X utf8 tests/normalization.py
python -B -X utf8 tests/direct_pcm.py
python -B -X utf8 tests/stream_integrity.py
python -B -X utf8 tests/spatial_ui.py dist/1.0.0/Reprise.html --without-module
python -B -X utf8 tests/beat_motion.py
python -B -X utf8 tests/home_swipe.py
python -B -X utf8 tests/rail_swipe.py dist/1.0.0/Reprise.html
python -B -X utf8 tests/bottom_sheets.py
python -B -X utf8 tests/android_scan.py
python -B -X utf8 tests/unsupported_music.py
```

- 接点算法可单独运行 `node --test tests/nearby.test.mjs`。已知波形的样本位置测试和音乐听感需分开验证。参见[精调推荐依据与限制](research-rc19-precision.md)。
- [音频与后台播放](research-rc19-audio.md)记录了音量均衡与后台切换的验证范围。公开版的兼容音轨回归使用合成文件并传入 `--without-module`，无需安装可选解码器。
- 动效和交互检查见[进度条与频谱](research-rc19-motion.md)及[手势、侧栏和底部面板](research-rc19-gestures.md)。触屏模拟和 Android 消息端口模拟无法验证真实扬声器、蓝牙输出、厂商省电策略或锁屏行为。
- Windows 完成打包后还可运行 `python -B -X utf8 tests/windows_playback.py`。该脚本启动本地 EXE，使用隔离配置和生成的音频，检查封面延迟时的实际播放、进度与关闭响应。测试结束后会保留独立的 WebView2 配置。

## 许可证

[MIT 许可证](../LICENSE) 适用于余韵自有源码。构建脚本会在播放器页面的 `template#notices` 中嵌入项目许可与第三方声明，包括 Mediabunny 的对应版本源码链接。Windows 压缩包另带 WebView2 的 `LICENSE.txt` 与 `NOTICE.txt`。使用可选模块时，脚本还会嵌入其第三方声明。
