# Newmark Agent dev-0.6.9

## English

### Highlights

- Native desktop Computer Use on Windows gains a persistent app-scoped virtual input path: posted mouse/keyboard messages can address the selected window without moving the physical cursor, with explicit receipts for coordinates, applied state, and dry runs. Real-desktop mouse clicks are paced by a minimum interval, and observation/capture helpers cover window-local and occluded targets more reliably.
- Conversation archiving is responsive again on large workspaces. State persistence yields to the event loop while waiting for another runtime's lock, Markdown payload and manifest writes use asynchronous I/O, and archiving detaches/copies only the selected conversation instead of serializing the whole workspace history on the Electron main thread.
- The release workflow now includes a native macOS build job that runs the same `dist:mac` developer interface used locally. It invokes the same deterministic `dist:mac` developer interface (`--publish never`), compiling TypeScript/runtime bundles and packaging an unsigned app and DMG on GitHub's macOS 15 arm64 runner, verifies the bundle and disk image, and uploads them as the `newmark-agent-macos` workflow artifact.

### Platform packages

- Windows x64: MSI installer and portable ZIP
- Linux x64: AppImage, Debian package, and portable ZIP
- Android: development-signed APK for sideload testing
- macOS: unsigned compile/package-verification DMG as a GitHub Actions artifact; not part of the six-asset public prerelease matrix
- CLI/TUI: published separately to npm as `newmark-agent`
- A SHA-256 manifest accompanies the six public platform packages.

### Validation

- Windows: clean `npm ci`, `npm run build`, and `npm run release:version-check` passed locally; hosted `windows-latest` produced and uploaded the 0.6.9 MSI and portable ZIP. Local desktop/provider/subagent release gates ran; the full-release orchestrator stopped at `runtimeIsolationVerify` because this workstation's workspace path is treated as a remote assembly location by .NET Framework (the same freshly built helper loads from a plain local temp path), so this notes file does not claim a complete local `test:full-release` pass.
- Linux: cross-platform Newmark2DSH gates and live X11 fast Computer Use fixture validated under WSL Ubuntu; the GitHub release workflow rebuilds the Electron desktop packages natively on Ubuntu.
- macOS: native compilation and unsigned packaging are verified by the `build-macos` job in the platform release workflow; the job is also available through workflow_dispatch.
- Release tags are bound to the VERSION/package/Android version by `release:version-check`; npm publication uses trusted publishing from the tag workflow.

### Release limits

- This is a prerelease development build. Windows binaries are not Authenticode-signed. The Android APK uses the project's development signing identity and is not a Google Play release.
- The macOS DMG is unsigned and unnotarized, provided as a CI build artifact rather than a supported end-user download. It is not included in the GitHub prerelease asset manifest.
- Native Windows Computer Use features are Windows-specific. Linux validation under WSL2 is not a claim of bare-metal desktop acceptance, and macOS native behavior is limited to the hosted compile/package verification.

## 简体中文

### 主要更新

- Windows 原生桌面 Computer Use 增强应用范围的虚拟输入通路：通过投递窗口消息操作选定窗口，不移动物理光标，并为坐标、执行结果与 dry-run 返回明确回执。实体鼠标点击增加最小间隔节流，窗口观察与捕获更可靠地覆盖窗口局部及被遮挡目标。
- 修复大工作区下会话归档的响应性：等待其他运行时锁时让出事件循环，Markdown 载荷与清单改用异步写入；归档只摘取并复制选中的会话，不再在 Electron 主线程序列化整个工作区历史。
- 发布工作流新增原生 macOS 构建任务，直接复用本地开发接口 `dist:mac`：在 GitHub macOS 15 arm64 runner 上编译 TypeScript/运行时 bundle，打包未签名应用与 DMG，校验应用包和磁盘映像，并作为 `newmark-agent-macos` 工作流产物上传。

### 平台包

- Windows x64：MSI 安装包与便携 ZIP
- Linux x64：AppImage、Debian 安装包与便携 ZIP
- Android：用于侧载测试的开发签名 APK
- macOS：未签名的编译／打包验证 DMG，作为 GitHub Actions 产物提供；不加入六个公开预发布资产
- CLI/TUI：以 `newmark-agent` 名称单独发布到 npm
- 六个公开平台包同时提供 SHA-256 校验清单。

### 验证

- Windows：本机干净 `npm ci`、`npm run build` 与 `npm run release:version-check` 通过；GitHub 托管的 `windows-latest` 原生生成并上传 0.6.9 MSI 与便携 ZIP。本机已运行桌面、provider、subagent 等多段发布门禁，但完整 `test:full-release` 编排在 `runtimeIsolationVerify` 停下：此工作站路径被 .NET Framework 视作远程程序集位置（同一枚刚构建的 helper 从普通本地临时路径可正常加载），因此本说明不宣称本机完整 `test:full-release` 通过。
- Linux：在 WSL Ubuntu 实机上运行 Newmark2DSH 跨平台门禁与真实 X11 fast Computer Use 夹具；GitHub 发布工作流会在 Ubuntu 原生重新构建 Electron 桌面包。
- macOS：平台发布工作流中的 `build-macos` 任务验证原生编译与未签名打包；也可通过 workflow_dispatch 手动触发。
- 发布 tag 通过 `release:version-check` 与 VERSION/package/Android 版本绑定；npm 发布由 tag 工作流通过可信发布完成。

### 发布边界

- 本版为开发预发行版。Windows 二进制未做 Authenticode 签名，Android APK 使用项目开发签名，不是 Google Play 发布包。
- macOS DMG 未签名也未公证，只作为 CI 编译产物，不是受支持的最终用户安装包，不计入 GitHub 预发布资产清单。
- 原生 Windows Computer Use 新特性仅适用于 Windows。WSL2 的 Linux 验证不等同于裸机桌面验收；macOS 原生行为验证范围以托管 runner 的编译/打包结果为准。
