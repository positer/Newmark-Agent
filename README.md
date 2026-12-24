# Newmark Agent

**本地优先的个人 Agent 工作站。** 桌面（Windows / Linux）、Android 与终端 TUI / CLI 共用同一套对话、工作区与运行时契约；会话、文件、终端、浏览器、Computer Use、Git/GitHub、SSH、MCP 与技能都在策略边界内由 Agent 调用，长期记忆与工程约定留在本机。数据默认保存在 `~/.Newmark`。

[下载与安装](#下载与安装) · [主要能力](#主要能力) · [Newmark2DSH 插件](#newmark2dsh-插件) · [使用](#使用) · [开发](#开发) · [架构](#架构) · [安全与隐私](#安全与隐私) · [许可](#许可)

## 主要能力

- Electron GUI、`Newmark --TUI` 与 `Newmark --cli` 共用工作区、对话和运行时契约。
- Build、Plan、Goal 与 Flow 支持长任务、队列、暂停/恢复、上下文压缩和可追溯 WorkRun。
- 文件、终端、编辑器、浏览器、Computer Use、Git/GitHub、SSH、MCP、技能、自动化与 Memory Lab 均受策略边界约束。
- 模型按供应商部署隔离；同名模型不会共享凭据、验证状态或路由证据。
- Android 支持本地对话、Agent 可调用的工作区终端、本地工具、Memory Lab、系统日程读取/创建与系统分享接收，也支持配对桌面端后的远端对话、文件上传和工作区操作。
- Android 设置中的「读取所有文件」和「读取应用列表」是 Agent 工具面的硬开关。关闭文件开关时只暴露内部 `files/newmark/workspace` 安全目录；开启后跳转 Android 系统授权页，应用内开关与系统授权同时有效才开放最新文件/共享存储工具。应用列表同样要求应用内开关与系统「使用情况访问」授权同时有效。两项都不依赖 Root/Shizuku。移动端冷启动默认恢复上次本地对话，远程对话仅在用户主动选择设备后进入。
- Android 本地 Agent 在兼容服务拒绝 Chat Completions 的「工具 + 推理强度」组合时，会自动切换到 Responses API；若模型明确不支持 `temperature`，会移除该参数重试并继续流式呈现思考、正文与工具调用。
- 新安装不预置供应商或密钥；用户自行添加供应商，升级不会清除已有配置。

## Newmark2DSH 插件

本地构建已适配 DSH 0.4 系列预览版的原生工具注册表及工作区、设置与预设接口，旧接口仅作兼容回退；配置页已按 Unified 详情的实际画幅重排并保留 NewMate 全幅视图；heartBeat 接入 DSH 原生会话续跑 API，原生恢复优先，未接管的登记仍由 heartBeat 兜底。安装与验证范围见 [Newmark2DSH](Newmark2DSH/README.md)。


NewMate 在开启陪伴时按本地时段显示问候，文案随日期轮换。它还支持可热重载且随版本增补新成员的 pretoken 检查与通信工具族，以及按模型窗口预算执行的长期对话衔接。

桌面端可以把 **Newmark2DSH** 装进 DeepSeek Harness，让持久记忆、桌面自动化与私人秘书式陪伴进入 DSH 会话：

| 组件 | 帮你完成什么 |
| --- | --- |
| **MemoryLab** | 长期树状记忆、全量本地 RAG 段落索引与短期任务交接 |
| **ComputerUse** | 插件负责虚拟桌面及实体桌面回退；Windows 上每次实际输入自动回传独立的前后全屏截图、点击时间戳和前后说明，支持一次批量发送固定点击序列；Windows 官方 CU 调用时显示环绕特效 |
| **Agent API** | 用统一接口发现工具、派发工具、调用授权模型完成一次 Agent 运行 |
| **NewMate** | 按任务召回长期记忆的对话、稳定核心记忆（5k 上限）、先通读工作区变动再提醒的低打扰主动联系、定时待办、自己刷新与管理会话；用户发起的轮次还能在宿主权限与沙箱内调用宿主的文件、命令与网页工具（宿主自身没有 shell 工具时退回内置 `newmate_shell`，按平台从 PowerShell 7 → 5.1 → cmd 或 bash → sh 选择），主动检查轮次不带这些工具；DSH 本体对话可用异步 `newmate_chat` 转达并取回回答，NewMate 会把这类输入与页面聊天、微信区分标注为「DSH 对话」；纯社交和低风险普通对话可走只读轻量路由，请求实际工作时保留完整工具 |
| **heartBeat** | 登记重启后任务，在宿主恢复后可靠交接并留下消费回执 |
| **工作区 RAG 记忆（Dev / rDev 预设）** | 每个工作区在自己的 `.newmark-rag/` 中保存独立记忆，不读写 MemoryLab 的全局 `~/.Newmark/Memory Lab`。`workspace_rag_query` / `workspace_rag_read` / `workspace_rag_remember` / `workspace_rag_forget` / `workspace_rag_checkpoint` 五个主动工具对所有预设的会话可用；只有选用 Dev 或 rDev 预设时才启用用户请求的自动被动推送、思考期自主召回（续步时从新提交的推理/可见文本做降噪词法检索，带置信门控、每轮去重与次数上限）、协议提示与每轮强制收尾回录，未选用时不会被动推送或自主召回。检索使用 ICU 词边界降噪的词法分词与 BM25 风格评分 |

写法、配置页、版本管理与更新说明在 [Newmark2DSH 产品页](Newmark2DSH/README.md)；完整文件树与实现记录见 [OVERVIEW.md](Newmark2DSH/OVERVIEW.md) 与 [维护约定](Newmark2DSH/taste.md)。

## 下载与安装

从 [GitHub Releases](https://github.com/positer/Newmark-Agent/releases) 下载与系统对应的构建：

| 平台 | 发布资产 |
| --- | --- |
| Windows | `Newmark-Agent-<version>-x64.msi`、`Newmark-Agent-<version>-win-unpacked-x64.zip` |
| Linux | `Newmark-Agent-<version>-x86_64.AppImage`、`Newmark-Agent-<version>-amd64.deb`、`Newmark-Agent-<version>-linux-unpacked-x64.zip` |
| Android | `Newmark-Agent-<version>-android.apk` |

Windows MSI 为整机安装包；便携 ZIP 解压后即可运行。Linux 可选择 AppImage、Debian/Ubuntu 安装包或解压版。Android APK 需要允许当前文件来源安装未知应用。当前发布属于未签名或开发签名的预发布构建，请从项目 Release 页面下载并核对发布资产。

## 远端触及与 Tailscale

远端触及功能需要桌面端和 Android 端协同使用 [Tailscale](https://tailscale.com/) 虚拟组网。两台设备应加入同一个 tailnet，桌面端开启 Remote Touch 后，再使用配对二维码或 Tailscale 地址连接。

建议配置：

1. 在电脑与 Android 设备安装并登录 Tailscale，确认双方处于同一虚拟网络。
2. 在桌面端开启 Remote Touch，或使用 `Newmark.exe remote on`。
3. 使用 `Newmark.exe pair` 显示配对二维码，并由 Android 客户端完成配对。
4. 确保系统防火墙允许 Newmark 使用 TCP `47890`；不要把该端口直接映射到公网。

普通局域网在路由可达时也可连接，但跨网络、移动网络和异地设备应使用 Tailscale。配对令牌与供应商密钥属于私密数据，不应进入截图、日志或仓库。

## 使用

启动桌面 GUI 后，可在设置中添加供应商、模型与工作区。终端入口：

```text
Newmark --TUI
Newmark --cli --help
```

常用 CLI：

```text
Newmark.exe validate-models --selected provider/model
Newmark.exe memory-lab --help
Newmark.exe pair
Newmark.exe remote status
```

用户配置、凭据、对话、缓存和归档默认位于 `~/.Newmark/`。仓库中的 `DESKTOP/config.example.json` 仅用于展示配置结构。不要提交真实 `config.json`、API Key、配对令牌或生成的用户数据。

## 开发

桌面端需要 Node.js 24 与 npm：

```powershell
cd DESKTOP
npm ci
npm run build
npm run test:full-release
```

Android 需要 JDK 17 与 Android SDK：

```powershell
android\gradlew.bat -p android testDebugUnitTest lintVitalRelease assembleRelease
```

修改版本号时使用唯一版本同步命令（版本号本身只写在清单与 `VERSION` 里，不写进 README）：

```powershell
cd DESKTOP
npm run release:version-set -- <version>
npm run release:version-check
```

默认完整发布打包：

```powershell
cd DESKTOP
npm run release
```

该命令执行桌面端完整门禁、Android 单测与 Release lint，并在根目录 `release/` 生成 Windows MSI/ZIP、Linux AppImage/deb/ZIP 和 Android APK。推送 `dev-X.Y.Z` 标签时，GitHub Actions 会独立构建三端并把六个同名资产发布为 prerelease。

## 架构

桌面端远程服务只在用户明确开启后监听；移动端远端操作继续使用桌面端的工作区、对话和运行时身份，不把前台选择当作写入目标。

```text
Windows / Linux GUI     TUI / CLI          Android
          \                |                /
           \               |               /
            Conversation- and workspace-bound runtime
                           |
      Agent / Provider / Tool / Context orchestration
                           |
      Local state, Memory Lab, archives and workspaces
```

完整内部结构、文件树与历史验收记录见 `OVERVIEW.md` 与本地归档（未纳入公开仓库）；README 只描述当前能力与使用方式。

## 安全与隐私

- 凭据保存在用户本地配置中，并在诊断和验证输出中脱敏。
- 高风险工具受参数校验、能力供应和授权边界保护。
- 浏览器、运行时事件、草稿、队列和归档按工作区与对话目标隔离。
- 不建议将 Remote Touch 端口直接暴露到公网；异地连接使用 Tailscale 虚拟组网。

## 许可

Copyright © 2025 Newmark AI. All rights reserved. 具体许可边界见 [LICENSE](LICENSE)。

## 版本与历史

**README 不写具体版本号。** 发布版本、发布说明与历史记录在 [VERSION.md](Newmark2DSH/VERSION.md)、[GitHub Releases](https://github.com/positer/Newmark-Agent/releases) 与本地 `archive/` 中；本文件只描述当前能力，改了功能就改描述，不追写版本。

## NewMate 静默回复

NewMate 可在确认、致谢或主动检查没有新进展时自行判断并静默完成。聊天和委托待办照常结算，静默结果不会生成桌宠气泡或转发到微信 ClawBot。

Newmark2DSH 的 NewMate 在对话初始化时加载 MemoryLab 全树标签名，同步提供按需检索和 DSH 对话回访能力。参见 [插件说明](Newmark2DSH/README.md)。


## 2026-12-16 · NewMate 双层桌面执行实验

Windows 桌面协作增加实验性低风险自动放行、主脑纠偏与角色标记。默认关闭。 [组件说明](Newmark2DSH/OVERVIEW.md) · [实测记录](Newmark2DSH/archive/20261216-0004-reflex/report.md)


## 2026-12-16 · NewMate 预期驱动执行

实验功能可按预期画面推进本地桌面任务，支持超时恢复、界面重排和主脑接管。默认关闭。 [复杂任务与激活测试](Newmark2DSH/archive/20261216-plan-cu/report.md)

## 2026-12-16 · CU 范围授权与 Off

NewMate 在准用模型页提供可选的 CU 分层执行。主代理只划定任务边界，快速模型固定关闭思考。可跟随主代理或指定支持图片与 Off 的路由。默认关闭，开启前提示双模型的截图传输及额度消耗。[实机结果](Newmark2DSH/archive/20261216-plan-cu/report.md)


## 2026-12-16 · 随机突发反应测试

新增隐藏窗口测试记录，比较 OpenCode Go 的 1214 Fast 和官方 Flash，并测量随机指令绘制至窗口接收点击的完整耗时。实验不会修改默认模型。[实测报告](Newmark2DSH/archive/20261216-0939-fast/report.md)


## 2026-12-16 · 每 100 毫秒并行反射测试

在独立的 DSH 练习窗口测试并行截图请求、三态回复和自动划除已完成项。实验未启用到日常配置。[并行实测](Newmark2DSH/archive/20261216-0954-pipeline/report.md)


## 2026-12-16 CU 分层实机复核

Windows 桌面分层执行仍处于工作区验证阶段。已授权且本地可辨识的突发操作可独立响应，复杂图标仍需云端判读。原版高 DPI 界面与云端路径尚未稳定达到 1 秒，未发布到日常安装包。


## 2026-12-16 图标识别与连接诊断

分层 CU 支持在同一会话复用已核验的低风险图标外观。每次重新定位并检查上下文。当前在 Windows 练习窗口验证，未发布。

## CU 纯云响应目标

Newmark2DSH 分层桌面操作的纯云响应发版目标为每次正确点击不超过 1200 ms。当前仍在验证，尚未达标。

## 2026-12-16 · NewMate 直接操作键控游戏

`computer_use_fast` 的箭头/组合键可由主循环用 `observe`（带画面）→ `act`（`key down` 等）直接投递，并在投递后回传自动前后截图；`op:"task"` 仅用于短表单/对话框，NewMate 不再用程序脚本或额外浏览器实例替代已授权的桌面操作。[排查与修复记录](Newmark2DSH/archive/20261216-2245-newmate-2048/report.md)

## 2026-12-16 · 真实 Edge 2048 复测与方向键修复

直接发信给 NewMate 的实测确认：旧安装包能真实左/右键点击、输入文本并触发 `ctrl+f/l/a` 与缩放组合，但裸方向键全部“回执成功、盘面不动”。工作区已将方向键等扩展键改走携带 `KEYEVENTF_EXTENDEDKEY` 的原生虚拟键投递，并修好 Windows 键收据与关闭弹窗后的误报；工作区代码在同一真实 Edge 2048 上复测四方向均生效（分数 4→8→16）。运行中安装包尚未重装，仍为旧行为。[实测与修复记录](Newmark2DSH/archive/20261216-2256-newmate-live-fastcu/report.md)

## Newmark2DSH 桌面感知

全局工具 `computer_use_fast` 支持单应用后台操作和自适应传图。设置 `hybrid: true` 后，常规表单优先返回控件树，目标缺失或控件不足时附上截图。需要辨认颜色、图形或画布时请用 `vision: true`。详见[使用说明](Newmark2DSH/README.md)与[历次本机安装、NewMate 和跨平台发布记录](Newmark2DSH/docs/desktop-history.md)。

## 2026-12-17 追加 · 全键盘虚拟投递与输入保护

- 虚拟桌面（隔离隐藏桌面）及真实桌面单应用非占用输入不再只投递零 lParam 的按键消息：Chromium render widget 收到带扫描码/扩展位的同步键盘消息，修饰键与文本插入按实际键盘状态生成，支持印刷 ASCII/标点、控制键、F1–F16 与 Ctrl/Shift/Alt 组合键；Windows 系统组合仍要求真实全桌面。
- 路由优先级：隔离虚拟桌面或已有可见窗口的真实单应用非占用优先；真实全桌面物理模式仅在确有 OS 全局必要或低干扰路径已证明不可用时使用，结束必须恢复前台并释放租约。
