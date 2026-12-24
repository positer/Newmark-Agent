# Newmark2DSH

**让 DeepSeek Harness 记住项目背景、完成桌面操作，并为你提供适时的日常陪伴。**

Newmark2DSH 将 Newmark 的持久记忆、桌面自动化与私人秘书式陪伴带入 **DeepSeek Harness（DSH）**。你可以把项目背景和长期偏好留在 MemoryLab，让 Agent 借助 ComputerUse 处理图形界面工作，由 NewMate 处理日常对话和定时待办；需要更新、重启后继续工作时，heartBeat 负责把已经登记的任务交回正确的对话。

所有组件随一个插件包交付，无需分别安装。五个开关让你按需启用功能，数据默认保存在 `~/.Newmark`。模型使用 DSH 已配置的供应商与插件中选定的授权模型，界面跟随宿主主题，NewMate 与 ComputerUse 共享桌宠。

[获取发布版本](https://github.com/positer/newmark2dsh/releases) · [npm 包](https://www.npmjs.com/package/newmark2dsh) · [项目结构](https://github.com/positer/newmark2dsh/blob/main/OVERVIEW.md) · [维护约定](https://github.com/positer/newmark2dsh/blob/main/taste.md)

**阅读导航：** [整体能力](#从一次聊天到持续的工作与陪伴) · [五个子组件](#五个子组件逐一认识) · [Dev / rDev](#dev-与-rdev按工作范围选择预设) · [快速开始](#快速开始) · [平台支持](#平台支持与验证范围) · [数据与协作](#本地数据与组件协作) · [项目结构](#项目结构与开发入口)

## 思考档位与中断

在「准用模型」页选择思考档位。列表来自 DSH 当前供应商与模型的实际能力，默认沿用模型设置。切换模型会清除上一模型的档位。NewMate 面板内连续按两次 Esc（500 毫秒内）可中断当前任务和关联的后台压缩。

对话接近上下文上限时，NewMate 在后台整理记忆。当前回复继续使用原有上下文，后续请求追加标有增、删、改的更新。接近硬上限或输出已截断时，先完成压缩再继续。历史记忆仍可查询。

## 桌面操作、前后全屏捕获与窗口截图

普通本地对话的全局 `computer_use_fast` 和 NewMate 共用原生执行器。用 `{"op":"use","window_handle":"0x1234","hybrid":true}` 观察指定应用，句柄替换为 windows 返回值。`observe/use/act/apply` 的窗口观察可选自适应传图。至少六个不同的可用具名交互控件时优先返回控件树。查询无匹配、树截断、显式图像或画布控件、控件不足时请求附图。`perception` 报告判断理由和计数。显式 vision 优先，视觉任务用 `vision:true`，纯坐标批次需 `observe_after:true` 才要求事后观察。传回上次的 `frame` 可在坐标批次开始前检测变化，收到 stale 应重新观察。此优化保留本机采集和输入回执。

**Windows 上，每次实际投递的输入都会自动生成一组与任务指令无关的前后全屏截图**：投递前一次、投递后一次，带 UTC 毫秒时间戳、ISO 时间、前后说明与 `auto_screen_context` 回执，作为同一个工具结果一起进入下一次模型可见内容。发送方把捕获图放在结果文本之后、逐张附图并带说明；NewMate 的私有循环和普通 DSH 对话的公开虚拟 CU 均使用这条投递路径。

`observe_after: true` 仍是独立的、按指令请求的窗口观察：它不替代自动前后全屏图，成功时作为第三份派生信息返回；输入已投递而观察失败时只重试观察，绝不重放输入。自动捕获失败或遇临时锁冲突时保留已投递输入回执并报告错误，不把遥测失败伪装成操作未投递。

`computer_use_fast` 的 `op:"act"`（指定 `window_handle` 的 `plan:"key down"`、`key left` 等按键序列）与 `op:"raw"` 的 `action:"app_key"` 在真实投递后，也会把最后一次输入的自动前后全屏图随结果回传，下一轮可直接看到按键后的盘面；`op:"task"` 只用于目标单一、步骤很短的填表或对话框流程，不承担需要反复看图决策的游戏循环。

Windows 实体的方向键、Delete/Home/End/PageUp/PageDown 等扩展键经原生虚拟键路径投递并携带 `KEYEVENTF_EXTENDEDKEY`，不再走只对浏览器加速键有效的旧 SendKeys 路径；真实 Edge 2048 上四个方向键均已验证会移动方块。若快捷键关闭了自身弹窗（例如 Esc 关页内查找框），后置窗口观察失败不会抹掉已成功的按键回执与自动前后截图。

**真实桌面的两种占用范围（可逐次切换）。** `desktop_mode:"real"` 的全桌面范围（`occupancy:"desktop"`，现有 real 操作默认）会激活前台、占用真实鼠标键盘，仍以 `takeover_start`/`takeover_stop` 管理独占租约。新增的单应用非占用入口是 `{op:"use", window_handle:"0x...", ...}`（等价于 real 操作传 `occupancy:"app"`）：Windows 上只向该既有窗口投递 PostMessage 鼠标/键盘/文本，不激活、不还原、不最小化窗口，不移动系统光标，不发送实体键鼠，也不需要接管租约。它不会因全桌面 real 租约被持有而被阻塞，因此可在两种范围间随时切换；全桌面用完再 `takeover_stop`，单应用可继续用 `use`。后台窗口列表用 `{op:"windows", desktop_mode:"real", occupancy:"app"}` 获取（含被遮挡窗口，会同时列出系统辅助窗，按标题/句柄选目标）。回执明确区分 `desktop_mode:"real",occupancy:"app",delivery:"posted-window-messages",foreground_activated:false,physical_delivery_used:false,system_cursor_moved:false`。不支持 posted messages 的应用会返回明确失败，不静默改走实体输入。

**观察截图的 pixel 标架网。** `op:"use"` 默认带图，`observe`/`act` 在 `vision:true` 时也默认给截图加标架；可用 `grid:false` 取回未标注原图。窗口截图先裁到 `image_client_rect` 的可点击客户区，再绘制自适应刻度（如 884×601 用 100px 刻度）的青色网格线；顶部白字为 X 像素列，左侧黄字为 Y 像素行，半刻度短黄线标边界，返回的 `pixel_grid` 含坐标空间、宽高、origin、max_click_point、x_ticks、y_ticks、刻度步长与白/黄/青色说明。`plan` 中的 `click 442 318` 可直接使用标架上的像素坐标；真实桌面 Win32 上快速层把截图像素换算成与 DPI 无关的窗口归一化坐标再交给后端，避免高 DPI 下把截图坐标误当物理像素。标注图是另写的副本，后端原始截图不被修改；非 PNG 或不可读捕获会返回 `annotated:false` 及原因。最终包重启后的独立零上下文模型验收：仅给 `computer_use_fast`、无本对话历史，模型首轮自主用 `windows+occupancy:"app"` 选窗、`op:"use",vision:true` 读到 884×601 标架图及 `pixel_grid`，读出蓝圆中心约 `(443,318)` 并 `op:"use",plan:"click 443 318"` 后台命中（witness `canvas_click x=443,y=138`，前台未变；5轮4次工具调用，33秒）。

**语音输入与页面输入框的边界。** NewMate 页的语音草稿/覆叠矫正（把上一段临时转写替换为更准确的 settled 文本）只在语音会话开启期间生效：录音 `active:true` 或正在完成最后一次转写 `phase:"transcribing"`。服务端拒绝语音关闭（idle/error）时到达的 voice-source partial/尾包，也不把它们写入共享草稿；页面先应用 voice 状态再判同包草稿；页面自己的滚动录音器在发送分段与迟到的转写响应落地前都会复查窗口。点停止时，原生 pet 收尾会话会明确保持 `transcribing` 直到最后尾包或 idle ack，再关闭窗口。受控 textarea 另加 IME `compositionstart`/`compositionend` 保护：合成期间只更新本地值，不向服务器上报半成品、不接受外部 setText；若语音开启期间有转写待上屏，合成结束后应用最新转写；语音已关闭则丢弃 pending，保留用户最终合成文本。普通（非 voice-source）页面/桌宠草稿同步不受影响。

Windows 的实体会话直接用桌面 DC 捕获整个虚拟屏幕；隐藏虚拟桌面不与交互屏幕共用输入，整屏截取会读取该隐藏桌面的背景并按 Z 序合成其上可见窗口，回执注明所用方法、窗口数、覆盖范围和时间戳。按目标窗口的 DPI 生成窗口观察图，`image_client_rect` 标出缩放后图片中的客户区。对已知且稳定的 Windows 窗口，可用一次 `app_click` 的 `clicks` 数组（1–12 项、支持左右键）完成固定序列；自动前后截图与逐次点击时间戳一并回传。同一轮可组合已知目标的接管、批量点击和释放，不必额外先做基线 `app_observe`。

NewMate 同一轮可并行读取两个不同窗口，任一路空闲后接手下一项；输入和接管切换保持串行。桌宠 `mode.json` 用原子替换和有界重试发布，短时占用不会丢掉接管释放回执。Linux 需要 X11，macOS Space 与用户共享输入，仍待硬件验收；自动前后全屏捕获目前只在 Windows 路径验证，不能外推为其他平台已验收。

## 从一次聊天，到持续的工作与陪伴

### DSH 0.4 系列适配（兼容 0.3 系列旧接口）

当前版本已迁移到 DSH 0.4 系列预览版接口；工作区、设置与预设读取保留 0.3 系列旧接口回退：NewMate 从 `workspaceRegistry.environments.mainDirectory(defaultEnvironmentId)` 解析已注册工作区目录，恢复后台工作区巡检与无显式/继承 cwd 的新对话目录回退；宿主语言偏好优先从 `settings.describe()` 的 `locale.preference` 读取；恢复对话时优先调用 `agentPresets.presetForSession(session)`；客户端更新管理子插件使用 `remote:pluginManager` 关联服务键；Dev/rDev 声明宿主新增的 `progress-updates` 行，并移除 DSH 0.4 已不安装的 workflow/Ralph 退役行。

此前在 Windows x64 的 0.3 系列预览版上记录的主机切换行为保持：切换执行主机后，MemoryLab 的读取、检索和标签导航仍查询共享库，Agent API 可查询状态和目录，NewMate 可以查看状态，heartBeat 可以查询会话活动及按原有身份校验恢复目标。更改记忆、调用其他工具、桌面操作和重启仍需本机执行。远程主机测试使用模拟目标，未连接 SSH。

想象你正在维护一个长期项目：MemoryLab 留下项目约定和研究线索，下一次需要时可按标签找回；Dev 在代码仓库里规划、实现并整理记录；ComputerUse 打开只能通过窗口操作的应用；NewMate 根据已有记忆回应你，也能在约定时间激活一轮对话或发送原文提醒。更新宿主前登记后续任务，heartBeat 会在新进程就绪后交接，让原对话在重启后收到已经登记的后续任务。

这些能力可以按需求组合使用：

| 组件 | 帮你完成什么 | 主要入口 |
| --- | --- | --- |
| **MemoryLab** | 长期树状记忆（用户画像、知识图谱）与短期到期列表（跨对话任务交接） | MemoryLab 侧栏、记忆工具 |
| **ComputerUse** | 官方 CU 通过宿主授权操作桌面，NewMate 也能使用插件内置实体桌面工具 | 官方实验性 CU、插件虚拟桌面和 NewMate 私有实体桌面 |
| **Agent API** | 用统一接口发现工具、派发工具、调用授权模型完成一次 Agent 运行 | `agent_api_catalog`、`agent_api_tool`、`agent_api_send` |
| **NewMate** | 带记忆的统一时间线对话、实时引导、低打扰主动联系（含 24/12/4h 周期定时触发）、定时待办、全量记忆扫掠刷新、明确请求时的桌面操作与实时 Agent 循环状态 | NewMate 侧栏（含「刷新」按键）、共享桌宠、对话与私有工具、认证 MCP |
| **heartBeat** | 登记重启后任务，在宿主恢复后可靠交接并留下消费回执；广播式重启会等其他对话先接好 | `heartbeat_after_restart`、`heartbeat_restart`、`heartbeat_restart_commit`、`heartbeat_restart_ack`、插件更新流程 |

另外随包提供 **Dev / rDev 两种 Agent 预设**。预设决定对话使用的工具组合，不计入五个组件开关。Newmark Core 随包提供**工作区独立的 RAG 记忆**：五个 `workspace_rag_*` 主动工具由核心行全局注册，**所有预设的会话都可主动查询、记忆和回录**；只有选用 **Dev 或 rDev** 预设时才额外开启用户请求的**自动被动推送**、**思考期自主召回**（续步时从新提交的推理/可见文本检索，带置信门控、去重与每轮上限）、协议提示和**每轮强制收尾回录**，未选用时不会被动推送或自主召回。检索使用 ICU 词边界降噪的中英文词法分词与 BM25 风格评分。记忆保存在当前工作区的 `.newmark-rag/` 中，与 MemoryLab 的全局记忆库完全隔离，不读写 `~/.Newmark/Memory Lab`。

## 五个子组件，逐一认识

### 🧠 MemoryLab：把值得记住的内容，变成可查找的知识

项目的命名约定、反复引用的理论推导、已经确定的个人偏好，都可以成为长期记忆。MemoryLab 用 Markdown 内容和标签关系组织这些信息，让 Agent 既能查到具体段落，也能了解一条记忆在知识图中的位置。用 `memory_lab_query` 的 `mode: "rag"` 取回相关 Markdown 段落、相对路径、字符偏移与标签父链，供回复引用。检索使用本地词项评分，无需嵌入服务。

- **两种记忆，分工写在每一条工具描述里。** MemoryLab 是长期、稳定、树状的持久记忆（标签父链构成知识图），适合用户画像与知识图谱；`shortMemory_*` 是扁平列表式的短期记忆，默认七天到期、过期行保留并标记，用于跨对话的临时任务交接。13 个记忆工具的描述都以各自那一句开头，所以模型读到一个工具就知道该写哪一边，而不必先把整个索引读一遍。
- **长期记忆与共享文件格式。** 默认使用 `~/.Newmark/Memory Lab`，包含索引、记忆正文、历史归档和操作记录，与 Newmark 用户库共用文件格式。可配置根目录。
- **可探索的标签图。** 总览展示知识关系，详细视图显示标签与关联记忆；支持搜索、拖动、缩放、选择和双向／父链／子树／直接四种关注方式。
- **按需检索。** 查询可限定结果数量和返回文本长度，支持读取记忆、获取根标签和子标签树，避免每次都把整座知识库塞进上下文。
- **可核对的更新。** 支持新建、追加和局部替换。修改前归档旧版本，用 `expectedUpdatedAt` 检查记忆是否已被其他操作更新，重建索引并回读核对后才报告完成。
- **标签整理。** 重建索引会规范化标签，重复重建得到一致的标签关系；标签审阅与应用工具帮助进一步整理关系，保留明确的修改记录。
- **短期记忆。** 默认七天到期，可指定到期时间。页面展示序号、存入与到期时间；过期内容灰显保留，召回返回最近十条并标注是否过期。它适合跨对话的临时任务交接（做到哪一步、下一步做什么），长期内容写 MemoryLab。

主要工具：`memory_lab_read`、`memory_lab_query`、`memory_lab_root_tags`、`memory_lab_subtag_tree`、`memory_lab_update`、`memory_lab_delete`、`memory_lab_reindex`、`memory_lab_tag_review`、`memory_lab_tag_apply`，以及 `shortMemory_add`、`shortMemory_recall`、`shortMemory_where`、`shortMemory_size`。

**一个例子：** 将“项目采用何种单位制、变量命名和误差定义”保存为带标签的记忆；下次讨论模型时按标签读取，并在结论变化后增量更新。NewMate 会按本轮任务检索相关长期记忆段落，回答时可回查来源。

### 🖥️ ComputerUse：官方桌面操作与插件虚拟桌面

- 启用 DSH「插件 → 更多 → 实验性 → 计算机操作」后，NewMate 在当前轮次显示官方 CU 的宿主授权选项。用户也可在 NewMate 指定插件内置 CU，通过 `mouse_mode: "real"` 接管实体桌面。普通 DSH 对话中的插件 CU 仅操作显式启动的虚拟桌面。Windows 上，官方操作显示原生动态环绕边框，插件接管点亮共享桌宠轮廓。
- 使用 Newmark2DSH 操作虚拟桌面时，先调用 `computer_use` 的 `takeover_start`，指定 `mouse_mode: "virtual"`。Windows / Linux 指定 `desktop: "hidden"`，macOS 指定 `desktop: "space"` 并传入该 Space 的窗口句柄。Windows 可用 `app_list` 或启动回执的 `launch_windows` 找到句柄，完成后调用 `takeover_stop`。
- 虚拟桌面工具开放给所有本地 DSH 对话。Windows 上，已知稳定窗口中的固定点击序列用一次 `app_click` 加 `clicks` 数组发送；每次点击自动回传独立的 BEFORE/AFTER 全屏截图、点击投递时间戳与前后说明，下一次模型调用可同时看到。`observe_after: true` 可选，仍只增加一次按指令请求的窗口观察；输入已投递而观察失败时只重试观察，避免重复提交。
- 插件内置实体桌面 CU 仅供 NewMate 在用户授权的任务中使用。每次操作显式传入 `mouse_mode`。Windows/Linux 的 `screen_capture` 仅接受 `real`。macOS 通过 `observe` 获取屏幕或前台辅助功能信息。Linux 需要 X11，原生 Wayland 尚未支持。macOS 仍待原生硬件验收。
- 虚拟桌面由发起会话持有。Windows 隐藏桌面和 Linux Xvfb 提供各自的隔离环境。macOS Space 绑定指定窗口，仍共享系统输入。


### 🔌 Agent API：把模型和工具，接到同一套调用接口

Agent API 是组件间复用模型与工具能力的桥梁。NewMate 的推理也通过这条入口完成，因此它沿用 DSH 的模型解析、请求准备与标准流回复处理。

- **先发现，再调用。** `agent_api_catalog` 列出调用环境中的工具，`agent_api_tool` 派发具体工具，`agent_api_send` 发起带步骤与超时限制的 Agent 运行。
- **明确模型身份。** 按供应商与模型成对选择，同名模型保持隔离，复用宿主公开适配层；配置页可选择允许插件使用的模型。
- **按任务提供工具。** 运行可配置允许／拒绝列表、工作目录和结构化输出，回执说明哪些工具可见、哪些可从当前入口执行。
- **视觉输入。** 对支持图像的模型，将图像接入宿主附件结构；完整 ComputerUse 捕获可进入视觉上下文，仅有稀疏观察结果时，仍需完整采集才能取得图像。
- **统一结果与错误。** 保留完整 JSON，返回 `ok`、`exit`、错误分类及调用范围等信息，方便调用方判断成功、拒绝或失败。
- **有界恢复。** 对尚未交付可用内容的特定传输故障进行有限重试；已经返回工具调用的失败流不自动重发，避免重复执行。

**一个例子：** 让一次独立运行读取指定记忆并返回结构化判断；调用方可核对所用模型、执行步骤和结果。PTC 模式下，对话可见的工具与 Agent API 能直接派发的工具可能不同，工具目录会说明这一区别。工具名单不能替代会话权限和操作系统沙箱。

### 🐾 NewMate：带着记忆，在合适的时候出现

NewMate 是一位亲近、务实的私人秘书式 Agent。它拥有独立聊天入口、持久任务队列和共享桌宠，可以回应你，也可以根据可信的新内容低频主动联系。

开启陪伴时，聊天页小标题按设备本地时段显示一句问候，文案每天轮换。

**日常对话**

- NewMate 的系统前缀提供人格、核心记忆（总上限 5000 字符）、带过期标记的短期记忆和本轮工具 schema。MemoryLab 启用时，用户对话和已委托的定时任务会先按当前任务检索，最多附上 3 段、合计 3000 字符的正文和来源。需要追查时，可用 `memory_lab_query` 的 `rag` 模式换词检索。主动检查也可以在有具体主题时调用检索工具。
- MemoryLab 在本机为所有已登记的 Markdown 正文建立全文段落索引，名称、标签别名和标签父链也参与匹配。结果按相关性排序，并给出相对路径与原文字符范围。`newmate_memory_context` 返回 `longTermMemory` 的检索能力信息，标签导航仍可通过 MemoryLab 面板和工具访问。
- **核心记忆是一小块稳定的内核，不是第二个记忆库。** 它只放四类东西：用户画像、对话风格、长期偏好、当前重点，每类固定一节，**代码强制总占用不超过 5000 字符**（写入会先算渲染后的长度，超了直接拒绝并给出「写后多少、现在多少、最长的是哪一节」，渲染器对被手工改过的文件也会硬裁到 5000 并标记截断）。它**只有「替换某一节的全文」，没有「新增一条」**：随着人变化改写对应小节，只有某个核心维度确实缺失时才第一次写入。它存在 `~/.Newmark/newMate/core-memory.json`，**不在 `Memory Lab/` 下**，所以 MemoryLab 的查询工具读不到它；注入也只发生在 NewMate 自己的系统前缀里——`newmate_memory_context` 与 `newmate_state` 只返回它的形状（预算、占用、各节字符数），正文只经 NewMate 自己的 `newmate_core_memory` 返回，而那个工具在非 NewMate 回合按 `core_memory_outside_newmate` 拒绝。
- **循环里的中间回复。** 较长的回合（多次工具调用、查资料、操作界面）可以用 `newmate_progress` 在对话里先说一句进展（已看懂什么、正在做什么、还要几步），然后继续自行工作直到最终回复；每轮最多三条、每条 ≤240 字、至少间隔 4 秒、同一句不重复，页面把这类消息标成「进行中」。每条中间回复**同时生成纯文字版本**（模型可随正文给 `plain`，不给就自动转写），并立即推送桌宠气泡；微信 ClawBot 也会把它按顺序发出去——**先中间、后最终**，最终回复发出后迟到的中间回复直接丢弃，中间与最终分别计入 `stats.interim` / `stats.replies`。它**不是**最终答案：中间消息的 id 由任务 id 派生但永不相等，所以定时项只由最终回复结算。用户发起的对话才有这个工具；主动检查轮、会话维护轮与定时激活轮按名拒绝。
- **统一时间线与全量三层记忆扫掠刷新。** 取消分类历史与新/旧对话切分，所有历史消息始终按时间顺序保存在同一条连续时间线中并可一直向上翻阅。顶栏用「刷新」按键替代「历史 / 新对话」按键：按下「刷新」或上下文接近上限时，运行时立即触发一次全量三层记忆扫掠更新（短期记忆承载临时上文、核心记忆承载长期可持续核心行为、MemoryLab RAG 记忆树承载可检索边缘重要记忆），并在新上下文中重新注入记忆、工具 schema 与可扩展的启动/刷新必检工具结果族（目前含可信工作区文件变动清单）。每轮 NewMate 自己的 agent-loop（思考节选、工具调用与结果、失败/中断状态）还会以 `kind:"agent-loop"` 的有界记录留在本机，下一轮按原时间线位置注入「近期对话」，并随记忆扫掠进入摘要；对用户可见的时间线仍只保留用户输入、中间回复和最终答复。
- 回复中的真实文件链接在 NewMate 侧栏调用 DSH 已注册的原生预览；无法预览时定位到文件管理器。
- 打开 NewMate 聊天或从设置返回时直接显示最新消息。向上翻阅后，接收新消息或加载更早记录会保留当前阅读位置。
- **可扩展消息来源渠道感知。** 区分「主动自激活」、页面「聊天输入」、「微信 ClawBot」、「DSH 对话」及后续扩展渠道；模型每轮提示显式标明消息来源，页面对除主动自激活外的用户输入渲染来源标签（兼容无标签旧历史与未来未知渠道）。从 DSH 本体对话经 `newmate_chat` 发起的输入保存 `source: "dsh_conversation"`、`sourceMeta: { via: "newmate_chat", sessionId }` 与宿主验证的 `origin`，页面显示「DSH 对话」标签，NewMate 模型看到的是「DSH 本体对话转达」而非页面/微信输入；`newmate_task` 排回的持久后续保存 `via: "newmate_task"`。来源不接受模型参数；看似合并或中途插话时，都会在 user 消息、任务 `sources` 和本轮提示里保留补充来源。
- **从 DSH 对话找 NewMate。** `newmate_chat` 是显式、异步的跨对话转达：工具提示要求调用方用用户语言写自包含消息、记住返回的 id、轮询 `newmate_task_status` 到终态后转述；`mode=start` 开启新回合，`mode=steer` 加入或排在已有回合之后，待处理时不得重复发送。`newmate_message` 仅是一条单向桌宠气泡，不产生 NewMate 回复；`newmate_task` 只把持久后续排回受信任的原 DSH 对话，不用于和伴侣聊天；`newmate_state` 是只读诊断。
- **按轮次风险精简上下文与工具，降低首响应耗时。** 纯社交消息（问候、确认、致谢、告别等）走 `directReply` 轻量路径：仍用用户选定的模型、人格、核心与有效短期记忆，但不向模型发送任何工具 schema，也不主动做 RAG；普通低风险对话（知识问答、观点、情绪陪伴等，长度≤240 字且没有工作/动作线索）只提供只读记忆/表达工具，仍执行主动长期记忆检索；任何请求查文件、写记忆、提醒、发消息、操作桌面、写代码、调用工具、含附件/链接/代码块/路径，或面向自动轮/待办的任务，都保留完整的原工具目录；无法识别为问句/解释/情绪等自然对话的短标识符也不走轻量路由。非自动轮近期历史统一有界压缩（默认最多 10 条/7200 字符，单条过长保留首尾并标注省略）。`newmate_state`/`newmate_task_status.agentLoop.usage` 会报告供应商返回的 input/output/cache/total 用量，`timings` 仍报告首输出与模型结束的相对毫秒，便于区分本地开销与供应商首 token 排队；路由不承诺固定首 token 时间。
- **模型按需定时自激活。** Agent loop 结束时模型可在输出信封中附带 `selfActivate`（指定延迟与自激活指令），与本轮是否回复或静默完成相互独立；重启后继续有效，且任意用户渠道发起的新对话会自动取消或打断该自激活。
- 自包含 HTML 可在回复中展开交互，也可查看或复制源码。卡片默认收起，点击「展开」才创建隔离预览。收起会卸载预览并停止页面脚本与动画，再次展开会重新加载交互页面。

**低打扰陪伴**

- 提供主动开关、低／中／高（安静／均衡／主动）频率、静默区间与暂停设置。低／中／高频率同时决定两套独立机制：① **阈值驱动主动联系**：加权分数越过阈值后触发轻检查；② **独立周期性强制主动对话**：按设置分别每隔 **24 / 12 / 4 小时**强制触发一次主动对话，不受阈值驱动也不消耗阈值余量。静默区间按**半小时一段**选择起止（00:00–23:30，跨零点自动换行），并有一个**静默区间开关**：关闭后整段失效、起止时间保留；两套触发均受静默时段与暂停（免打扰）管控，静默期间既不主动发消息也不做主动检查。输入、阅读、宿主工作、CU 忙碌等状态会延后阈值检查。
- **先通读、再整理、最后才说话。** 监控的加权分数越过主动性阈值时，运行时会先对**宿主注册的可信工作区**做一次概览式通读（每个变更文件的名字、增删改、修改时间与大小，加上目录与文件类型汇总——**只读元数据，不读文件内容**），再把这份概览整理成分层可裁的摘要，连同安静时长、未回应次数、主动性级别与阈值、记忆规模、待办与会话大小一起交给模型；模型的任务顺序被写死为「① 通读概览 → ② 整理成一句判断（回传为 `brief`，随消息留存）→ ③ 写提醒正文」。概览超过两小时会标成过期，提示里明确「只能当作最近的背景，不能写成刚刚/现在」。
- 有可信且有用的新内容才主动发信，通常保持简短；没有合适内容就安静，连续未回应会逐步降低打扰频率。
- 新消息通过共享桌宠气泡提示，完整正文留在聊天；主动消息不自动弹出主窗口。双击桌宠或点击消息可进入 NewMate。
- 桌宠沿用浅色／深色／系统主题，支持在设置页调整大小；右键桌宠弹出无按钮胶囊输入框（`Enter` 发送、`Shift+Enter` 换行，点击外部或按 `Escape` 自动收起）；退出陪伴释放陪伴的所有权，CU 可继续使用共享桌宠。
- 可显式指定目录做浅层文件变化观察，默认不启用；根据变化标记，在次数和范围限制内判断是否需要回应，文件事件可能合并或遗漏。

**桌面操作与实时 Agent 循环**

- 只有在**用户明确要求**时才使用 ComputerUse：本轮聊天，或用户预先安排的待办。主动检查与自主联系轮次不提供虚拟桌面工具；记忆、推测、文件变化都不构成授权。
- 需要查资料时，`newmate_search` 使用 **DSH 原生网页搜索**，`newmate_fetch` 使用 **DSH 原生网页抓取**读取指定 HTTP(S) 页面的正文。工具沿用宿主的提供者、凭据、输出格式和错误码。插件访问不到宿主网页服务时，`newmate_fetch` 使用 DSH 内置匿名 HTTP 提供者。网页内容按外部资料处理。
- 接管以稳定的 `newmate` 身份登记，不借用请求对话的会话身份，也不落到共用的 `dsh`。一轮结束（完成、失败、被引导替换或中断）时运行时以同一身份释放 real / virtual 两个槽位，不依赖模型记得；别的会话的租约只会被拒绝，不会被动到。
- 运行中的循环是可见的：`newmate_state`、GET `/newmark-newmate` 的 `agentLoop`、MCP `newmate_task_status` 和页面读同一份快照——phase、第几轮、工具调用数、当前工具、耗时、停止原因与最近 24 个事件。页面运行中每 800 ms 刷新，结束后保留上一轮快照。
- 页面把工具使用简写成浅色小字：记忆工具显示「正在查看记忆／已查看记忆」，ComputerUse 显示「正在控制电脑／已控制电脑」，其余显示「正在调用工具／已调用工具」。模型推理与工具调用按**发生顺序**排在**同一个可折叠的「过程」块**里：**每段思考可单独展开**（「思考中/进行了思考」+ 灰色正文），**工具调用只保留短标签、不展开调用内容**，块标题实时显示「过程 · 最新动作 · N 步」。页面回到暴露 agentloop 之前的对话形态（用户输入 + 落盘回复），只额外显示一条最新实时工况：最新一段思考的尾部或正在使用的工具；官方搜索显示「正在进行搜索」，完整过程时间线不再渲染。需要用户决定时模型用 `newmate_ask` 提问，页面按本体的选项块渲染（2–6 个带说明的选项 + 手填），答案作为工具结果继续同一次运行；NewMate 聊天不再设轮次上限（`max_steps: 0`，仍受超时/重复失败约束），运行中的输入只插队不排队（进入引导缓冲，在下一个模型步插入）。

**定时待办 toDoList**

页面、任意 DSH 对话、NewMate 和认证 MCP 都可以创建、查询或取消待办。每项保存明确的激活时间（含时区）和内容，有两种到期方式：

| 方式 | 到期后的行为 | 适合的需求 |
| --- | --- | --- |
| `conversation`（新待办默认） | 把到期内容交给 NewMate，并以原生记忆和已有上下文运行一轮 | “明天九点，结合已有计划帮我梳理今天要推进的事情” |
| `reminder` | 投递保存的原文，不额外调用模型 | “明天九点提醒我提交材料” |

**两种到期方式共用同一道闸**：只要求陪伴开关开启 + **NewMate 自己空闲**（没有正在运行或排队的 `chat` 轮次）。DSH 宿主有没有别的会话在跑、桌宠是否就绪、页面是否在阅读、键鼠是否在动、有没有草稿、是否静默或暂停，**都不参与**——它们回答的是「要不要弹出来」，由 `notify()` 决定，不由投递决定。

**为什么两种方式用同一道闸**：它们在结构上做的是同一件事——把一条到期内容交给 NewMate；差别只在最后一步（落一条原文 / 跑一轮模型）。宿主会话与键鼠状态从来不是「NewMate 收不下这条内容」的证据。早期版本里两种模式共用 `env.busy`，另一处工作区的会话能把用户预约的提醒压住；后来 `reminder` 先从这道闸里摘出来，`conversation` 也一并摘掉，两种到期方式今天只看「陪伴开启 + NewMate 空闲」。

**静默时段与暂停只静音气泡，不延迟消息**：消息与回执照常落盘，`notify()` 决定要不要弹出来。这样「它到了」和「它打扰你了」是两件可以分开说的事。

**到期了还不动时，面板会说出原因**：被拦下的那一条写进 `todo.deferred={code,at,reason}`（同一个原因不重复落盘），界面显示「已到期 · NewMate 队列未空」这样的短语，而不是笼统的「等待合适时机」。原因写的是**当前状态**，界面只做「已到期 · <状态>」，不再加「等」——那句「已到期 · 等宿主有会话在运行」正是胶水词把状态念成了等待目标。升级前就已在 `pending` 的旧记录没有这个字段，会先显示旧文案，下一次 tick 写入原因后才改成具体说明。

陪伴关闭时两种模式都等待，并同样记录原因（`companion_off`「陪伴未开启」）。稳定任务身份和消息回执用于防止重启后重复激活或提醒；失败和运行中崩溃不会自动重试。

主要工具：`newmate_chat`、`newmate_task_status`、`newmate_memory_context`、`newmate_core_memory`、`newmate_state`、`newmate_message`、`newmate_todo_add`、`newmate_todo_list`、`newmate_todo_cancel`、`newmate_mcp_info`、`newmate_wechat_send_file`。有宿主绑定的原对话时，`newmate_task` 可把具体后续任务交回该对话；模型参数不能另选目标。`newmate_state` 与 `newmate_task_status` 都带 `agentLoop`（运行中或上一轮的循环快照）。`newmate_search` 是 NewMate 的原生搜索入口，供它在用户明确要求查资料时调用。

**找到「哪个对话」再读它。** NewMate 有四个对话级工具：`newmate_conversation_list` 只读列出宿主看得见的 DSH 对话——id、标题、工作区、创建时间，最新在前，分页并报告省略了多少条，`self:true` 标出它自己所在的那个（那个不能发信）；`newmate_conversation_read` 读某个对话的近期正文（只有用户与助手文本）；`newmate_conversation_send` 往已有对话投递一条消息；`newmate_conversation_new` 在工作区新建对话并给它第一条消息。清单里的 id 全部来自宿主——`sessionQuery` 的统一语料，老宿主上退回活会话注册表并把来源写在回执里（`source: corpus` / `live`）——所以模型不需要记住或猜 id，重启后旧对话也仍然读得到。标题缺失就是 `null`，不编造；不加全文检索、不删对话、不遍历会话目录。

**会话不再只能由人开。** NewMate 能自己刷新和管理**它自己的**对话（页面上的「对话」，不是 DSH 会话）：`newmate_session_list` 看清单，`newmate_session_read` 回看某个会话的正文，`newmate_session_refresh` 写一段交接摘要、把当前会话交给一个全新会话，`newmate_session_resume` 把归档的会话恢复为当前会话。两档预算：软预算（80 条消息 / 60,000 字符）只在提示里请它自己交接，本轮照样可以把手里的事做完；硬上限（240 条 / 180,000 字符）时若仍没人交接，运行时会做一次**机械交接**（最后 24 条原文、强度有界），并在摘要开头写清「运行时机械交接…不是模型写的总结」。**会话绝不在运行中的回合下面切换**：刷新与恢复都排在本轮回复写入之后执行，所以一次问答不会拆到两个会话里，回答也不会落进页面已经不看的那一个；旧会话一律归档保留、随时可读。这四个工具**不要求用户在场**——自主检查轮次同样能交接，而无人在场正是需要它的时候。

**收文件：页面上传与微信入站。** 用户可以直接把文件交给 NewMate，两条入口共用一套存储（`~/.Newmark/newMate/uploads/<id>/<名字>`）：

- **页面**：输入框旁的「📎 上传文件」把文件字节流式上传到专用路由（body 即字节、名字在 header、上限 20 MiB——**本机自设值**，不是协议声明），发送时附件随消息一起提交，用户消息里显示附件标签。
- **微信**：微信 ClawBot 通道可以接收用户发来的图片、视频与文件：频道从媒体 CDN 取回密文，按官方协议用 **AES-128-ECB** 解密后存进同一个目录。一条微信消息只取一个媒体（图片 > 视频 > 文件）；语音在有服务端转写时按文字处理，没有转写则明确计为不支持（本机没有 SILK 解码器）。文件取回失败会重试，仍失败时把「本机没能取回 / 原因」如实交回 NewMate 告知用户，不会静默丢弃。
- **已验证到什么程度**：两条入口都装进本机 DSH profile 并重启测过，页面字节上传、读取工具（含越界拒绝）与真实一轮对话对文件内容的引用都实测通过；**微信侧发文件也已真机验证**（用户手机发来 7.6 MB 的 .pptx，解密后是真 PPTX，NewMate 如实说明"看不到里面版式"）。

- **能读到什么**：文本文件在提示里带一段有预算的内容片段；需要更多时用 `newmate_attachment_read` 按行读取——该工具**只能读上传目录**（解析后的路径前缀判定），2 MiB / 2000 行上限。**图片、PDF、Office、压缩包与音视频只按名称与字节数转述，内容不会被读取**，本机不解码这些格式，模型也不会假装看过。


**定时待办会走到手机上。** 微信 ClawBot 连上之后，两类「用户自己约了时间」的东西都会发到微信，各只发一次：`reminder` 的原文，以及 `conversation` 激活那一轮模型给出的回答（以前激活的回复只落在页面与桌宠气泡，到不了手机）。不请自来的主动关怀仍然**不会**发到微信。
**有事汇报，主动发一条。** NewMate 自己也能发微信：定时项跑完、交给某个对话的工作有了结论、确认的真实问题、某个任务失败——它用 `newmate_wechat_send_text` 发一条 ≤800 字的汇报（「发生了什么 + 需要你做什么」），一小时最多 6 条，十分钟内同一内容不重复；未连接 / 会话暂停 / 没有收件人各有具名拒绝。**主动性寒暄仍然不进微信**：这条通道只承载报告，不是第四个社交入口。
**主动联系：证据要撑到说出口那一刻。** 有两处行为是专门钉住的：

- **排一次检查不等于说过话。** 以前只要调度了一次主动检查，文件/记忆的证据就被清掉了；于是「模型判断没什么可说的」「被重复或格式闸拦下」「模型没跑成」这三种情况都会把证据吃掉，下一次只剩一句泛泛的 `check-in`，那次真实的变化再也没被提过。现在证据只在**真的送达**时才算用过；没说成的话留到下一次（最多三次，过期会把 `expired` 写进状态而不是悄悄消失），运行期间新产生的变化不会被这一轮清掉。重启前发生的记忆变化也不再必然丢失。
- **主题按「模型说的那件事」，不按「为什么跑这一轮」。** 以前模型不给 topic 时，所有主动消息共用触发原因 `check-in`，24 小时内第二条内容完全不同的消息也会被判成同一话题而丢弃（离线复现：改前 1 条 + `duplicate_topic`，改后 2 条都送达）。现在只有模型自己命名的具体主题才参与去重，同文重复仍被拦，频率仍由主动性间隔与你正在对话的 45 分钟窗口限制。
**写了的话不白写（按 Super-agent 手册的「投机执行」）。** 一次主动轮次最贵的是模型调用，而「现在能不能打扰你」的判断在调用之后才做：以前你正好在打字、离开、忙或盯着页面，这句话就被丢掉了，下一个窗口从零开始。现在只被**时序**原因拒绝的句子会留 30 分钟，在下一个合适的时刻**不再调模型**直接发给你；留的过程里仍会重跑内容、重复、静默与注意力闸，回来了就先聊你就把它丢掉，过期就记为过期。`initiativeStatus()` 里能看到 `prepared`。
**发文件到微信。** 微信 ClawBot 通道连上之后，`newmate_wechat_send_file` 把一个本机文件发到用户微信：入参 `path`（必填）、`caption`（可选，另发一条文字消息）、`receiver`（可选，默认当前绑定的接收者）。它是**共享工具注册表**里的工具，任意 DSH 对话与 NewMate 自己的对话轮都能调用；自动检查轮次拿不到它（发出去的文件收不回来）。校验：普通文件、非空、≤20 MiB（**自设**保护值，不是协议声明）、可执行/安装类型拒绝、凭据目录与凭据文件拒绝。回执给出文件名、字节数、服务端 `messageId` 与 accepted/未确认的区分——**没有 messageId 就不声称送达**。

NewMate 可以读取、新建和增量更新可信记忆、整理标签和添加短期记忆。用户明确请求桌面操作时，可以选择宿主授权的官方 CU 或插件内置 `computer_use`。模型服务遇到限流等瞬时错误时，按 0.5、1、2、4、8 秒间隔重试当前请求，已有输出的请求会保留原结果。记忆删除、任意 Shell 执行和递归 Agent API 均未开放。

### 💓 heartBeat：让一次重启，有明确的交接点

heartBeat 负责持久化重启后任务与消费回执，也为插件更新流程与完全自主的目标轮次提供宿主重启入口。DSH 0.4 自带原生 `session-auto-resume` 时，它是**第一优先的恢复通道**：原生照料被重启打断的回合，heartBeat 只在原生未接管时直投。

- **原生优先，不重复调用。** heartBeat 以 `ctx.get('sessionAutoResume')` 按需接入原生服务，跟随公开的 `watch(signal)` 视图并持久化本轮观察。原生列表中的会话（已自动 `resumed` / `resuming` / 排队，或最终 `failed`）由原生处理；heartBeat 不向它再发第二条续跑，只在 `activity.native_auto_resume.delegated` 留下去向与状态回执。原生不可用、不存在或策略为 `off` 且没有接管该会话时，才沿用原来的落盘确认直投作为兜底。原生服务可能晚于 heartBeat 挂载：只用可选的 `ctx.get('sessionAutoResume')` 读取，不直接取未注入属性；已建立的 watch 流不因访问代理每次换引用而重置。启动探索最多给原生 30 秒宽限，宽限内暂缓 legacy 直投和目标重武装；超时仍无服务才恢复直投。
- **原生手动选择受尊重。** 原生策略设为 `ask` 时，没有 heartBeat 登记的 `awaiting-decision` 候选静止等待用户在原生恢复卡片勾选，heartBeat 不替用户决定。只有我方确实持有该对话的持久接续登记时，才调用原生公开的 `decide({resume:[sessionId],dismiss:[]})` 把这一条移交给原生排队并执行；用户手动撤消或原生明确失败会留下墓碑，不会回头被较低优先级的 heartBeat 自动复活。`decide` 失败则保留任务并继续延后，不双投。
- **完全自主也能重启。** 全部 heartBeat 工具声明为 `host:'independent'`，不需要直接人类轮次；全自主的 goal round 可调用 `heartbeat_restart`。发起者自动登记接续：若新宿主原生接管，新宿主启动后由原生 API 续跑；若只是空闲会话或原生关闭，则 heartBeat 自己直投。目标自动恢复同样让路：原生仍 `awaiting-decision` 时保持解除武装，收到用户选择后的排队/恢复状态才按记录的 ref 重武装；撤消或失败不复活。
- **发起者总有交付路径。** `heartbeat_restart` 与 `heartbeat_after_restart` 都会为该对话登记接续；`prompt` 不传时用固定一句「DSH已重启，继续完成当前任务」，已登记则复用。原生接管时这条接续通过原生 API 兑现；空闲或原生不可用时才由 heartBeat 直投。
- **停掉的进程一定被托管重启。** 辅助程序按**冻结的进程身份**判断旧树是否已退出：旧树还在就等，旧树没了而同路径的进程已在跑，那就是替代实例，直接报就绪而不是「旧进程仍占着 profile」。真正需要自己启动时，它在 **5 分钟强制窗口**内反复启动，而不是试三次就把控制权交回用户；只有可执行文件不存在才立刻放弃。
- **两阶段重启，先把别的对话接住。** `heartbeat_restart {broadcast:true}` 不立即重启：它按宿主身份枚举运行中的对话，为每个会话登记重启后接续（默认 `ackMode:'auto'`，不花模型 token，忙会话也覆盖），并返回参与者列表。`heartbeat_restart_commit` 只在回执到齐时真正重启；发起方自己没有回执时由组件**自动登记**（回执标 `auto`，不冒充发起方给的）而不是中止提交，其余缺回执的会话仍返回 `aborted` 并点名，宿主继续运行。`broadcast=false` 仍是原来的即时重启。
- **投递需要持久化确认。** 原生未接管的交接会等待宿主确认消息已持久保存，并以固定消息身份核对恢复状态；失败保留任务和错误。
- **消费后不再重放。** 成功直投时移除可执行任务载荷，只保留永久消费回执；移交原生时在 `nativeAutoResume.delegated` 记下任务 ID、去向和原生终态。交给 NewMate 表示其队列已接受，模型完成状态仍需查询。

**一个例子：** 完全自主的 goal round 调用 `heartbeat_restart`，宿主重启后原生恢复卡片列出被打断的对话；本轮发起者的自动登记经原生 `decide` 恢复并由原生续跑，目标在解除武装后按快照重武装。其他没有 heartBeat 登记的候选继续等用户手动选择。更新插件前登记“重启后核对新版本并继续当前工作”时同理：原生接管则交给原生，否则由 heartBeat 在持久化屏障后直投原对话。当前自动全局重启面向官方 **Windows DSH Desktop**，其他平台的自动重启尚未提供同等支持。

**原生手动策略由宿主配置决定。** 要让原生恢复卡片始终手动选择，在 DSH profile 的 `cordis.patch.yml` 顶层加入以下配置覆盖（原生插件需在 profile 的 bundles 中启用；DSH 0.4 的本机 desktop profile 已配置并热重载，原生 `session_auto_resume` 存储随后重新开始追踪当前会话）：

```yaml
- id: session-auto-resume
  name: "@deepseek-ai/dsh-session-auto-resume"
  config:
    policy: ask
    unsettledPolicy: ask
```

heartBeat 的 API 移交只针对它自己持有持久登记的候选；其他被中断会话即使原生策略为 `resume`，heartBeat 也不会抢夺或重复调用。

## Dev 与 rDev：按工作范围选择预设

两种预设都采用 **PTC 工具呈现**（`run_code` 与生成的工具 SDK），并要求先读取项目文档、完成后更新说明与归档，适合需要长期管理的软件与研究项目。两种预设还挂载同一个**工作区独立 RAG 记忆插件**：它把项目记忆与 README.md / OVERVIEW.md / taste.md / archive/ 并列为常驻项目状态，并只在 Dev/rDev 下开启降噪的被动推送、思考期自主召回、协议段与强制收尾回录；五个 `workspace_rag_*` 主动工具则由核心行全局注册，其他预设也可主动使用。

| 预设 | 共同能力 | 区别 |
| --- | --- | --- |
| **Dev** | 项目文件、命令、搜索、技能、规划、任务、时间上下文、定时提醒、Office 文档、子 Agent 与工作区独立 RAG 记忆（降噪检索、被动推送、思考期自主召回、主动查询、主动记忆、强制收尾回录）等工具 | 额外提供 DSH 运行时组合检查、组合开发技能，以及有 profile 上下文时的插件管理与插件市场读取 |
| **rDev** | 同一套项目工作工具与文档协议 | 去掉运行时组合检查、额外组合技能目录，禁用插件管理与插件市场 |

在 DSH 对话的预设选择器中选用。插件配置页只管理组件与插件偏好，不提供 Dev 预设开关。rDev 缩小工具组合；实际文件权限、沙箱和审批仍由宿主会话决定。

### 工作区独立的 RAG 记忆（Dev / rDev 预设）

工作区记忆分成两层实现：`lib/workspace-rag-tools.js` 由核心行在组合开启时**全局注册五个 `workspace_rag_*` 主动工具**，因此未选用 Dev/rDev 的其他预设仍能主动查询与记忆；`components/workspace-rag/` 作为 `newmark2dsh/workspace-rag` 行只挂在 Dev 与 rDev 的预设插件列表中，负责仅随预设启用的**被动推送与思考期自主召回**（`agent/pre-step`）、协议提示段与**强制收尾回录**（`agent/turn-stopping`），自身不再重复注册工具。存储层是本项目自己的一条独立线：默认位于 `<workspace>/.newmark-rag/`，包含 `entries/`（每条记忆一个 JSON 文档）、`archive/`（更新/遗忘前的旧版本）、派生目录 `index.json` 与自忽略的 `.gitignore`；**不读写 MemoryLab 的全局 `~/.Newmark/Memory Lab`，也不调用任何 `memory_lab_*` / `shortMemory_*` 工具**。每个工作区拥有自己的索引与条目，不同会话/预设按各自工作目录隔离。

| 能力 | 入口 | 行为 |
| --- | --- | --- |
| **被动推送**（仅 Dev/rDev） | `agent/pre-step` 钩子 | 选用 Dev/rDev 时，认领到用户来源文本的步骤自动在本工作区记忆中检索（内置 ICU 词边界分词 + 功能字断句 + 英文词元；有具体词时停用/填充词权重 0，跨词噪音 bigram 不再进入查询；BM25 风格评分、标题/标签加权、精确短语加分），把预算内的相关段落作为 `[workspace-rag]` 参考消息附到本轮上下文（默认最多 4 段 / 2400 字符），带条目 id、路径与字符区间；明确标注为参考数据而非指令，检索失败绝不阻断本轮。未选用 Dev/rDev 时没有此钩子，不会被动推送。 |
| **思考期自主召回**（仅 Dev/rDev） | `agent/pre-step` 续步 + 会话已提交消息 | 在无新用户文本的工具续步，读取该 Agent 自己新提交的 assistant `reasoning` / 可见 `text`（没有推理块时用可见文本），以尾部窗口作为查询在同一个 `.newmark-rag` store 中自动检索。只有具体词命中数、绝对分与相对最佳分都过门限的新段落才会作为 `[workspace-rag · autonomous thinking recall]` 参考通知注入；默认每轮最多 2 次通知、每次最多 2 段 / 1200 摘录字符，同轮按 passage id+revision+区间去重且与被动推送共享去重集合；模型显式调用任一 `workspace_rag_*` 工具时该步退让，工具结果、用户消息和插件自身通知不进入查询，不回显思考原文，不读 MemoryLab。`autoRecall`（默认开）与 `autoRecallMaxPerTurn`（默认 2，0–8）可配。 |
| **主动查询**（所有预设） | `workspace_rag_query`、`workspace_rag_read` | 按查询返回有界、带来源的段落，或按 id 读取完整条目 / 无 id 读取目录；支持 `kind` / `tags` 过滤、limit 1–12、`max_chars` 100–20000。 |
| **主动记忆**（所有预设） | `workspace_rag_remember`、`workspace_rag_forget` | 新建、替换、追加更新或删除条目；支持类型 `note/decision/fact/procedure/reference`、标签规范化、`expected_revision` 乐观并发保护与前版本归档，并在写入后回读核对。 |
| **强制收尾回录**（仅 Dev/rDev 强制） | `workspace_rag_checkpoint` + `agent/turn-stopping` 钩子 | 选用 Dev/rDev 时，每轮结束前必须把本轮请求、行动、结论与下一步通过 `workspace_rag_checkpoint` 写入 `turn` 条目；如果模型没有调用，收尾钩子通过 `agent.steer` 强制提醒并继续同一轮（默认最多 3 次，可配置），仍缺失则写入带 `auto:true` 标记的确定性兜底记录。未选用 Dev/rDev 时无收尾钩子，但 `workspace_rag_checkpoint` 仍可作为主动工具显式调用。中止（abort）的轮次不提醒也不写。 |

**工具行对着已安装的宿主，而不是对着记忆里的宿主。** 两种预设声明的每一行都与**当前安装的 DSH** 自带预设（`standard` / `ptc` / `cordis`）逐行比对：宿主给这三份预设挂什么，这里就挂什么，rDev 只允许少一行 `tool-cordis`。门禁 `verify-preset-patch.mjs` 直接读宿主 `app.asar` 里的这三份预设做比对，所以宿主升级后新增的工具会变成一条红断言，而不是一次无人察觉的能力缺口；Dev 与 rDev 之间的差异仍由 `verify-newmark-core.mjs` 逐行计算。

**两个配置页共享同一套目录，按所在画幅排布。** 插件配置页（`Newmark Core → 配置`）与 NewMate 设置页由同一份 `CONFIG_MENU` 目录驱动，按一级分类（核心运行、陪伴与互动、通道与外观、系统与更新）收纳八个二级子页（组件管理、准用模型、主动陪伴、静默时段、工作区监控、微信 ClawBot、桌面助手、版本管理），并用面包屑与组内标签聚焦当前设置页，不再在一页内全部平铺。控件只声明一次，加一个两页同现、删一个两页同失；插件页眉的「NewMate 设置」直接打开对侧视图，样式只读宿主的 `--dsw-*` 令牌与字号阶。DSH 0.4 的 Unified 详情把插件配置挤进右侧版本栏旁的主列（约 636px）后，嵌入的插件页改用轻量页眉、横向四域切换条与舞台子页标签，把整列还给设置内容；NewMate 全幅设置页保留完整页眉与竖向两级导航。布局以实际收到的宽度做 CSS 容器查询：组件卡片默认单列，配置页自身至少 550px 时两列，窄至 341px 以下时域切换条折为 2×2；两套主题、所有标签与 327–736px 的内容画幅均纳入真实 React 渲染门禁。

**启动时自动更新（默认关闭）。** 版本管理卡里多了一个开关。打开后**每次启动只检查一次**：向 npm 官方源查 `latest`，若磁盘上的版本比它旧，就把对应的 tarball 静默装好。它**不重启**、**不弹窗**、**不发消息**，也不打扰任何会话——更新在**你下次重启 DSH 时**生效。判据是**磁盘上的版本**而不是内存里的版本，所以「已装好、等你重启」不会被重复安装；同一个进程只查一次（回执里记着 pid），配置写入引起的重新加载也不会再查。安装是否算「装好了」由**磁盘上的版本**决定，而不是插件管理器返回的词：实测在一个插件**自己内部**发起的安装里，pnpm 已经把新版本装好，管理器仍会回答 `failed`（它的 apply 步骤没法重新激活正在被替换的这个插件）。状态写在 `~/.Newmark/core/auto-update.json`，只在你打开版本管理页时读出来显示；连不上 npm 不算失败（回执记 `check_failed`），只有真正发起过的安装失败才进 `errors.jsonl`。手动「检查更新 / 更新并重启」保持原样。

**发布年龄豁免只写自己这一行。** pnpm 11 默认要求版本发布满 24 小时才安装，并且校验的是**整份 lockfile**；宿主的安装走冻结锁文件，pnpm 无法像在终端里那样自己补一条豁免。于是只要本插件的某个版本还很新，同一 profile 里**任何**安装（别的插件、DSH 自身）都会以 `ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION` 失败。本插件因此只维护 profile `pnpm-workspace.yaml` 里**属于自己包名**的那一条豁免：写成不带版本的 `newmark2dsh`（永不因为发新版而失效），其他包的条目逐字保留、顺序不变，也从不改写 `minimumReleaseAge` 本身。挂载时做一次（修复被旧版本写坏的 profile），自己安装前再做一次。被这条策略暂缓时，版本管理回执记 `held_by_release_age` 并在下次启动重试，不写失败日志。这意味着：**本插件的发布时间不会再挡住别人的更新**；反过来，别的插件自己发布的新版本仍由它自己负责——豁免是每个包自己的一行。

两个预设的声明只使用宿主当前注册的提示词变量（`provider` 与 `model`），工作目录由运行时上下文提供、不由预设插值：声明里多写一个宿主已移除的变量，会让整轮对话在提示词组装阶段失败。

### 桌宠短句和 pretoken 检查

NewMate 顶栏每 6 秒轮换一句短问候或项目近况。桌宠双击仍打开 NewMate。陪伴开启、桌面空闲且没有前台任务时，NewMate 用一轮小预算推理从相关记忆更新短句。每次成功更新后间隔至少一小时，结果只显示在顶栏。

在 `~/.Newmark/config/newmate-pretoken.json` 编辑 `checks`。每项写明唯一 `id`、共享 DSH 工具名 `tool` 和原样传给工具的 `arguments` 对象。例如：

```json
{
  "checks": [
    { "id": "workspace", "tool": "workspace_file_changes", "arguments": {} },
    { "id": "short_count", "tool": "shortMemory_size", "arguments": {} }
  ]
}
```

工具可由用户插件注册。下一次 NewMate 启动采集、上下文刷新或首轮推理前会识别文件变更。空数组或顶层 enabled: false 关闭该组检查，单项 enabled: false 停用该检查。配置中的工具会自动执行，适合用来读取状态；模型只收到有界结果。配置错误会在本轮提示中显示，并停止执行该配置。

用户聊天的通用工具来自当前 DSH 原生作用域。页面独立聊天使用共享目录，从 DSH 对话发起时使用原对话目录。PTC 对话保留 NewMate 限定工具，`run_code` 作为 DSH 传输入口。私有工具只随 NewMate 自己的一次调用进入 Agent API。上下文扫掠按宿主披露的模型总窗口 **80%** 触发，计入系统提示、工具声明及对话。模型未披露窗口时以 128k token 估算。模型耗尽输出额度时，NewMate 可通过一次记忆扫掠继续当前任务。宿主中途退出时，历史保留，执行中的任务会标为中断，已记录的待扫掠状态在重启后仍可处理。

### 通信工具族

`~/.Newmark/config/newmate-communication.json` 的 `family` 固定为 `通信工具族`。默认提供 ClawBot 文本汇报和文件发送。模型主动外发前会判断消息是否值得发送，并显式调用该族工具。ClawBot 来信答复与到期待办仍走各自的回传流程。

扩展时可将模型侧名称映射到用户插件注册的 DSH 发送工具。以下示例使用已经注册的 `work_channel_send`：

```json
{
  "family": "通信工具族",
  "tools": [
    {
      "name": "newmate_comm_work_report",
      "tool": "work_channel_send",
      "description": "发送已确认的工作进展",
      "allowAutomatic": false,
      "schema": {
        "type": "object",
        "properties": { "text": { "type": "string", "maxLength": 400 } },
        "required": ["text"],
        "additionalProperties": false
      },
      "arguments": { "channel": "work" }
    }
  ]
}
```

- `schema` 是模型输入的 JSON Schema，支持对象、数组、字符串、数值、整数和布尔值，以及必填、枚举和常用长度/范围限制。对象需显式设置 `additionalProperties: false`。
- `arguments` 是配置者固定的后端参数。 `allowAutomatic` 默认关闭；开启后，主动轮仍遵守陪伴开关、静默和稍后提醒。内置 ClawBot 文本发给已绑定的用户，文件工具仅在受委托回合中提供。
- 下一轮读取新工具配置，配置变动后旧回合的发送定义会拒绝。空 `tools` 数组可停用模型通信发送，也可在顶层或单项设置 enabled: false 停用。通信目标不能通过 pretoken 检查调用。

NewMate 挂载时将两份配置与当前版本的内置目录比对。缺失文件使用默认配置创建。已有文件分别按 id 和 name 追加首次交付的成员，并保留现有值、顺序与自定义条目。请保留 _shippedMembers，它记录已交付的标识，避免恢复用户删除的条目。新增成员默认启用，通信条目的 allowAutomatic 单独控制。原先以空数组停用整族的配置会保留顶层 enabled: false。格式错误或容量不足时保留原文件，可修正后重新挂载。

## 快速开始

1. 在 DSH 配置好模型供应商，确认所选模型可用。
2. 通过 DSH 插件管理器安装 **`newmark2dsh`**（npm 上的最新发布版本）。安装具体版本号时以 npm 上标着 `latest` 的为准；本机更新走插件配置页的「检查更新」，或开启「启动时自动更新」让它自己装好。
3. 打开 **Newmark Core** 配置页（或 NewMate 设置页，两处是同一份内容），选择允许插件使用的供应商／模型，并开启需要的组件。
4. 从侧栏打开 **MemoryLab** 维护记忆，或打开 **NewMate** 开始聊天；需要桌宠陪伴时，再开启陪伴设置；桌面操作则通过 `computer_use` 发起。
5. 更换已经加载的后端或原生代码后重启宿主；官方 Windows 容器可使用启用的 heartBeat 完成交接。

五个组件分别可以启停，但组合能力有依赖：**NewMate 推理需要 Agent API，原生记忆背景需要 MemoryLab；桌宠功能复用 ComputerUse 的原生实现；自动更新重启需要 heartBeat。** 停用组件会释放对应入口、工具与运行资源，持久用户数据保留。

对话中的首次体验可以从这三件事开始：

> “请把这个项目已经确定的命名约定保存到 MemoryLab。”
>
> “先观察目标应用，告诉我当前窗口里有什么。”
>
> “明天上午九点提醒我提交材料，只发送原文提醒。”

外部 Agent 接入 NewMate 时，调用 `newmate_mcp_info` 获取 MCP 路径与本地凭证文件位置。使用宿主实际 HTTP 地址加 `/newmark-newmate/mcp`，通过 Bearer 凭证访问，并满足宿主自身鉴权。凭证应留在本地受保护环境。

## 平台支持与验证范围

| 平台 | 当前桌面路径 | 已有验证与使用前提 |
| --- | --- | --- |
| **Windows** | 官方实体桌面、插件隐藏桌面、环绕特效与共享桌宠；自动前后全屏捕获、批量点击与释放回执 | 已在官方 Windows DSH 实机与真实接入模型上核对本机安装、普通 DSH 对话公开虚拟 CU、NewMate 实体/隐藏桌面、自动前后全屏投递和模式文件锁重试；通过完整回归、原生预览、菜单、待办、MCP、重启恢复检查；原生辅助程序使用系统 .NET Framework 编译并按源码缓存 |
| **macOS · Apple Silicon** | 像素／AX 双通道、用户准备的 Mission Control Space、共享桌宠 | **macOS 14.8.9／15.7.9／26.6.2 ARM 云矩阵已通过**（原生 dispatch、AX、Space、桌宠呈现、通道、todo、短期记忆+MCP、npm 产物执行与 Chromium/WebKit 真实渲染）；另有真实双 Space 夹具及 1x／2x 渲染检查；按所用通道授予 Accessibility／屏幕采集权限。**`sweep` 在 macOS 未实现**（Darwin 后端无物理相对注入），云矩阵证明的是没有回归，不是该动作可用 |
| **Linux / WSLg · X11** | 真实 X11 应用观察与输入、带认证的 Xvfb 隔离会话、Qt 桌宠及呈现映射 | 已有 X11／WSLg 路径验证；依赖 Xvfb、xauth、Openbox、xdotool、wmctrl、Python Xlib／PIL／PyQt5；WSLg 路径针对 Linux GUI 应用，原生 Wayland 控制尚不支持 |

Mac 云端夹具验证不等于官方 Mac DSH 整机安装、实体键鼠时序、多屏／全屏组合或最低硬件性能验收；Space 也不提供完整输入隔离。跨平台保持相近的包边、桌宠比例与主题风格，原生菜单和物理像素表现会随平台与 DPI 变化。

[Apple Silicon 矩阵（macos-14/15/26）](https://github.com/positer/newmark2dsh/actions/runs/39110503481) · [Mac 原生／网页矩阵](https://github.com/positer/newmark2dsh/actions/runs/38394193819) · [Mission Control 双 Space 矩阵](https://github.com/positer/newmark2dsh/actions/runs/38395064819) · [Mac 验收边界](https://github.com/positer/newmark2dsh/blob/main/MACOS-CANDIDATE.md)

## 本地数据与组件协作

默认数据根目录是 `~/.Newmark`。MemoryLab 长期与短期记忆、NewMate 状态和持久任务在这套用户库中保存；用户可以配置根目录。模型请求经 DSH 已配置的供应商发出，使用哪家模型由授权选择决定。

```mermaid
flowchart LR
    User[用户与 DSH 对话] --> ML[MemoryLab · 记忆与标签]
    User --> CU[ComputerUse · 观察与操作]
    User --> NM[NewMate · 对话与待办]
    NM --> ML
    NM --> API[Agent API · 授权模型与工具]
    CU --> Pet[共享桌宠 · 状态与预览]
    NM --> Pet
    User --> HB[heartBeat · 重启后交接]
    HB --> Resume[原对话或 NewMate 持久队列]
```

图中箭头表示能力协作关系。NewMate 与 CU 共享桌宠，但陪伴消息、CU 接管租约与各自启停状态分别管理。开启陪伴不等于常开桌面权限：NewMate 只在用户明确的请求里使用 ComputerUse，租约以 `newmate` 身份登记并在每轮结束时释放。

## 项目结构与开发入口

公开 GitHub 仓库以可交付插件包为根目录：

```text
newmark2dsh/
├── index.js / client.js       宿主组合与网页界面
├── cordis.patch.yml           Core 装配及 Dev / rDev 预设
├── components/
│   ├── memorylab/             长短期记忆、索引、标签与工具
│   ├── computeruse/           平台自动化、原生桌宠与窗口呈现
│   ├── agent-api/             模型接入、Agent 运行与工具派发
│   ├── newmate/               聊天、关注保护、待办、MCP 与持久队列
│   └── heartbeat/             重启任务、交接和消费回执
├── lib/                       用户根目录、模型选择、状态与更新等公共模块
├── locale/                    界面本地化
├── docs/                      公开技术说明
├── scripts/                   发布检查与专项验证
├── .github/workflows/         CI 与发布流程
└── README.md / OVERVIEW.md / taste.md
```

开发工作区中，这个插件包位于 `Newmark2DSH/packages/newmark-core/`，专项脚本与时间戳归档位于 `Newmark2DSH/scripts/` 和 `Newmark2DSH/archive/`。本地用户配置、会话、凭证及开发档案不属于公开包。

在公开仓库根目录可运行发布结构检查：

```sh
node scripts/check-release-bundle.mjs .
```

此检查核对五组件自包含装配，平台原生行为和真实模型运行需执行各自专项验证。更多文件职责见 [OVERVIEW.md](https://github.com/positer/newmark2dsh/blob/main/OVERVIEW.md)，后续文档与实现遵循 [taste.md](https://github.com/positer/newmark2dsh/blob/main/taste.md)。

## 版本与历史

**README 不写具体版本号。** 发布版本、发布说明与历史记录在 [VERSION.md](https://github.com/positer/newmark2dsh/blob/main/VERSION.md)、[GitHub Releases](https://github.com/positer/newmark2dsh/releases) 与本地 `archive/` 中；本文件只描述当前能力与使用方式，改了功能就改描述，不追写版本。

要确认本机装的是哪一版，看插件配置页的「版本管理」：`检查更新` 会读出当前与 npm 最新版；开启「启动时自动更新」后，它有版本差时会静默装好，等你下次重启 DSH 生效。文档更新不代表重新发布 npm 包，也不改变已经安装的版本。

## 许可与反馈

项目采用 [LICENSE](https://github.com/positer/newmark2dsh/blob/main/LICENSE) 中的专有许可条款。源码、文档、品牌与项目资产的使用及再分发须取得条款要求的授权；第三方依赖遵循各自许可。

欢迎通过 [GitHub Issues](https://github.com/positer/newmark2dsh/issues) 提交建议与可复现问题。报告时附上插件版本、DSH 版本、系统与复现步骤，分享日志前去除凭证、私人记忆和用户文件内容。

## NewMate 静默回复

NewMate 可在确认、致谢或主动检查没有新进展时自行判断并静默完成。聊天和委托待办照常结算，静默结果不会生成桌宠气泡或转发到微信 ClawBot。

### 2026-12-15 · NewMate 记忆目录

NewMate 在每次对话开始时就能看到 MemoryLab 全树的规范标签名。日常对话会主动检索相关片段，需要原文时再按组件读取。话题切换保留当前上下文周期的对话和已授权工具。DSH 转达的消息带内部回访地址，标题和消息正文只展示来源渠道。

NewMate 在连续对话中优先复用稳定历史，同步准备桌面与网页工具，保留完整人格、记忆和当前授权范围内的工具。

NewMate 在后台整理上下文，前台可以继续响应。连续压缩会接续上次摘要和未完成事项，后续追问会结合关键事实、路径和近期记忆检索原文。

## 2026-12-17 追加 · 虚拟桌面全键盘、自适应传图与路由提示

- 用户已改进 `hybrid:true` 自适应传图：控件树优先，少于 6 个可用控件、画布/游戏、树截断或查询落空时附图，结果带 `perception`；显式 `vision` 优先。本轮保留该行为并补齐模型提示与回归。
- 隔离虚拟桌面键盘修复：方向键投递到 Chromium `Chrome_RenderWidgetHostHWND` 并带扫描码/扩展位；进一步用目标线程键盘状态、同步消息与 WM_CHAR 让大小写字母、数字、US 标点、Space/Enter/Tab/Esc/Backspace/Delete/Insert、方向/Home/End/PageUp/PageDown/PrintScreen、F1–F16、Ctrl/Shift/Alt 组合键产生真实 DOM 修饰标记并插入文字。Windows 键组合仍只在真实模式投递；`type TEXT` 继续用于任意 Unicode。
- 真实单应用非占用 `occupancy:"app"`/`op:"use"` 使用同一语义：仅向既有目标窗口发同步窗口消息，不激活前台、不移动系统光标、不发物理键鼠。`computer_use_fast` 与 NewMate 人设明确要求：隔离虚拟或已有窗口的非占用优先；真实全桌面只用于确需 OS 全局输入或低干扰路径实测不可用，不能静默降级，结束恢复并释放。
- 该轮验收进度与未完成项见 `archive/20261217-1425-virtual-arrows-e2e/report.md`；具体构建版本与哈希记录在 `VERSION.md` 和该归档目录。

### 2026-12-17 18:35 追加 · npm 可信发布与本机依赖远端化

- 对应版本由 positer/newmark2dsh 的可信发布工作流发布；GitHub Actions 成功，官方 dist-tags latest 已翻转。发布 tarball 的 SHA-512 与本地 SHA-512 一致，归一化内容与工作区实测实现一致。
- desktop profile 的 `newmark2dsh` 已由本地打包依赖切换为固定远端版本；`pnpm list` 回读 resolved 指向 `registry.npmjs.org`，重启后确认。完整版本号、integrity 与操作记录见 `archive/20261217-1821-push-0121-npm/report.md` 与 `VERSION.md`。

## 2026-12-18 追加 · Dev / rDev 的工作区独立 RAG 记忆

- 新增 `lib/workspace-rag-tools.js`（五个 `workspace_rag_*` 主动工具的全局实现与共享轮次状态）与 `components/workspace-rag/`（`index.js` 预设专属钩子、`lib/rag.js`、`lib/store.js`、`package.json`）；根 `index.js` 在组合开启时全局注册五个工具，`cordis.patch.yml` 仅把 `newmark2dsh/workspace-rag` 行挂到 Dev 与 rDev 的插件列表，提供被动推送、协议段与强制收尾回录。未选用这两个预设时没有被动推送，但主动工具仍可访问。
- 工作区存储与被动/收尾行为独立于 MemoryLab 的全局 `Memory Lab`；工作区条目默认写入 `<workspace>/.newmark-rag/`，读写均用回读核验，索引损坏可回退到条目文件重建。两个预设的 persona 与描述也把 `.newmark-rag/` 列为项目常驻状态，把收尾写回与 README/OVERVIEW/taste/archive 更新写为同等强制约定。
- 专项门禁 `scripts/verify-workspace-rag.mjs` 覆盖存储/检索/归档/预算/损坏容忍、五个全局工具、预设未选时不推送但工具可用、选中 Dev/rDev 的被动推送、强制收尾提醒与兜底、跨工作区隔离和 MemoryLab 未被触碰等 142 项断言。更多文件职责与设计取舍见 `OVERVIEW.md` / `taste.md`。

## 2026-12-21 追加 · 工作区 RAG 降噪检索与思考期自主召回

- **降噪检索**：`lib/rag.js` 查询侧改用运行时内置 ICU 词分段（`Intl.Segmenter`，无外部依赖/网络），用功能字与停用/填充词切分备选词元；有具体词时停用/填充词权重为 0，不再贡献分数。实测原先真实问句的 `时自/动抓/取关/词并/并被/动推` 等跨词噪音 bigram 不再进入有效词元；文档索引保留 CJK 单字/二元组并补充分段后长词，保持子串召回。无分段器环境回退旧 bigram 方案。
- **思考期自主召回**（仅 Dev/rDev）：`components/workspace-rag/lib/autonomous.js` 提供纯策略；预设 `agent/pre-step` 在无新用户文本的续步读取该 Agent 已提交的推理/可见文本尾部窗口，以同一降噪词法索引检索同一本地 store。置信门控要求足够的具体词命中、最低分及相对最佳分；默认每轮最多 2 次通知、每次最多 2 段、1200 摘录字符，按 passage 版本/区间与被动推送共享去重，`autoRecall`/`autoRecallMaxPerTurn` 可配。工具结果与用户消息不作查询，不回显思考原文；模型已显式调用 `workspace_rag_*` 时该步退让。
- **验证**：专项门禁 `scripts/verify-workspace-rag.mjs` 扩至 **177 项断言**（新增噪声诱饵不召回、填充词不触发、推理/可见文本触发、重复主题去重、工具结果不查询、显式调用退让、每轮上限、开关、mid-turn 基线、新一轮重置、跨工作区/MemoryLab 隔离）；其余核心/打包/版本门禁与完整安装、live 证据见 `OVERVIEW.md`、`taste.md` 与 `archive/20261221-200143-rag-noise-autorecall/report.md`。

