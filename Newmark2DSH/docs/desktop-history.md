# 桌面集成和发布记录

## 2026-12-16 · 本机安装已生效

已将修复后的 Newmark2DSH 本机打包为 `newmark2dsh-0.3.120-cu-516E2B652A.tgz`，经 `plugin_manager install_bundle` 写入本地 desktop profile 并完成托管重启；新宿主已加载新工具声明与新桌宠。安装文件、tarball 解包内容与工作区三方哈希一致，profile 共享 `pnpm-workspace.yaml` 的 scoped 条目已恢复合法引号。安装后的 NewMate 短回归因当前 real 窗口列表未列出 Edge 而阻塞（未误发按键），端到端桌宠复测待 Edge 窗口可枚举后再跑。[安装与核验记录](../archive/20261216-2327-local-install/report.md)

## 2026-12-17 · 真实桌面单应用非占用 use 与 pixel 标架网

`computer_use_fast` 的 `desktop_mode:"real"` 新增可随时切换的两种范围：全桌面 `occupancy:"desktop"` 继续实体前台键鼠与租约；单应用 `occupancy:"app"` / 专用入口 `{op:"use", window_handle, plan?}` 只向一个既有窗口投递 posted messages，不激活前台、不移动光标、不发实体键鼠，且在全桌面 real 租约持有期间仍可用。`observe`/`op:"use"` 的截图默认按客户区裁切并叠加带 X/Y 像素标签的青色标架网，返回 `pixel_grid` 元数据，`grid:false` 可取原图；Win32 快速层把像素标签换算为 DPI 安全的归一化坐标。工作区实测 witness：后台窗口收到 posted 文本 `HELLO_POST`、网格坐标 `(442,318)` 精确命中蓝色圆（canvas_click 442,138），前台/系统光标不变；真实租约持有期间仍可后台点击。最终包安装重启后，独立零上下文 `agent_api_send`（仅允许 `computer_use_fast`、5轮4次工具调用）自主选用 app occupancy 观察带标架图，读出圆心 `(443,318)` 并后台点击，witness 实收 `canvas_click x=443,y=138`、前台不变，证明不靠对话上下文即可上手。[实现、测试与安装记录](../archive/20261217-0008-app-use-pixel-grid/report.md)

同日追加修复 NewMate 页面输入框的周期性刷新：当陪伴桌宠运行时，页面麦克风实际走原生 pet 的自适应分段转写，partial/最终尾包经服务端 `applyServerVoiceOverlay` 改写共享草稿，再由页面轮询 `setText`。现把语音草稿结算与 overlay 矫正限定在语音会话开启（录音或 transcribing 收尾）期间：服务端拒绝 idle/error 时的迟到 voice-source draft，页面先应用 voice 状态再判迟到草稿、fallback 结算二次检查窗口，并为受控 textarea 增加 compositionstart/end 保护，输入法合成期间不接受外部 setText、不向服务器报告半成品，只在合成结束后结算。新增 40 项门禁（含真实控制器与真实 HTTP 路由），原语音/聊天/临时消息/统一循环回归全过。详见[修复与验收](../archive/20261217-0008-app-use-pixel-grid/report.md#五安装与运行时修复newmate-页面语音输入只在其开启时结算)。

## 2026-12-16 · NewMate 跨轮 agent-loop 连续上下文

NewMate 此前只把用户可见的输入、中间回复与最终答复存入时间线；自己的工具调用、结果、失败/中断过程只在运行中的内存快照里，下一轮看不到。现新增有界的本机 `loopTraces`：每轮真实的思考节选、工具调用与结果、失败/中断状态随轮次落盘，下一轮以 `role:"assistant", kind:"agent-loop"` 按时间顺序注入「近期对话」并标注不是用户输入；记忆扫掠也会摘要这些动作，旧 epoch 的 trace 不重复注入。成功的纯文本回合不重复存，失败/中断即使没有最终答复也保留过程。[排查、实现与验证](../archive/20261216-2350-agentloop-context/report.md) 已打包 `newmark2dsh-0.3.120-loopctx-308416A68D.tgz` 安装并托管重启；真实运行态回归：第一轮只回复 `REG_OK` 但内部调用了一次 `computer_use_fast windows`，第二轮禁止用工具仍准确答出工具名、参数与 `status:"listed"`。

## 2026-12-17 · Newmark Agent dev-0.6.9 跨平台发布

Desktop 0.6.9 合并了更强的 Windows 原生 Computer Use 虚拟输入/捕获通路和大工作区异步归档响应性改进；Android/桌面/锁文件版本已绑定为 0.6.9。发布工作流新增原生 macOS 构建任务，复用确定性开发接口 `npm run dist:mac`（显式 `--publish never`）在 GitHub 的 `macos-15` arm64 runner 上编译并打包未签名 DMG，作为 `newmark-agent-macos` CI 产物，不混入六个公开预发布资产。

Windows 本机干净 `npm ci`、`npm run build`、版本门禁与 Newmark2DSH 专项门禁通过；WSL2 Ubuntu 上 X11 实机夹具修复了像素标架副本的附件校验路径后 8/8 通过；托管 Windows、Linux、Android 构建通过。本机 `test:full-release` 的 .NET helper 加载受工作站路径远程程序集策略阻挡，发布说明如实记录，不冒充完整通过。最终提交/标签、GitHub Actions 运行与 npm `latest` 监测结果见 [发布记录](../archive/20261217-0100-release-069/report.md)。已推送 master 与 annotated tag `dev-0.6.9`；npm `latest` 已从 0.6.8 更新为 **0.6.9**（gitHead `f5e0d0a1`、SLSA provenance、319 文件），GitHub prerelease 七个资产与 SHA-256 清单上传完成。GitHub 原生 macOS runner 已成功编译并产出 arm64 DMG；验证步骤的路径深度与 `dist:mac --publish never` 修复见发布记录。
