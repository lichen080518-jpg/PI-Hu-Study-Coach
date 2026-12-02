# 沪学伴代码结构与运行流程

本文对应 2026-11-30 的当前实现，用于审阅模块职责、任务调度及关键交互。安装、模型配置和日常使用见 [README](README.md)。下文代码路径均相对于本文件所在的 `apps/hu-study-coach/`。

先区分三个层次：

| 名称 | 在本项目中的含义 |
|---|---|
| 业务任务 | 一份试卷批改、一次出题、一道错题分析或一次辅导对话 |
| `Tutor` | 服务端定义的辅导能力接口，包含 `mark / generatePractice / analyzeTeacherQuestion / analyzeWrongAnswer / talk` |
| Pi `Agent` | 一次模型请求尝试的执行对象；在 `runAgentAttempt()` 中创建，当前 `tools: []` |

多类业务可以同时等待模型响应；识别与复核、生成与验题的先后顺序由 TypeScript 代码编排。图中的服务端模块主要运行在同一个 Node.js 进程中，箭头表示函数调用或数据流，不表示每个模块都是独立服务。

## 1. 总体模块职责图

```mermaid
flowchart TB
    subgraph CLIENT["共享网页：client/，浏览器或 App WebView"]
        UI["页面与路由<br/>app.js、papers.js、dashboard.js<br/>worksheets.js、teacher-collection.js<br/>tutor.js、model-settings.js"]
        API["HTTP 与流式事件封装<br/>api.js"]
        UI --> API
    end

    subgraph MOBILE["Capacitor 手机容器：mobile/"]
        SHELL["仅内置连接/错误页<br/>shell/、vite.config.js"]
        BRIDGE["document-start 注入原生桥<br/>src/main.js、src/native-runtime.js"]
        NATIVE["相机 / 相册 / 文件 / 分享<br/>App 恢复前台与返回键"]
        UI -->|"client/platform.js"| BRIDGE --> NATIVE
    end

    subgraph SERVER["Node.js / Fastify：server/src/"]
        ROUTES["接入与权限<br/>app.ts、security.ts、http.ts<br/>各 *-routes.ts"]
        JOBS["整卷持久化队列执行器<br/>jobs.ts"]
        RESULTS["整卷结果处理<br/>exam-results.ts、exam-regrade.ts"]
        GEN["练习生成调度器<br/>worksheet-generation.ts"]
        DIRECT["单题分析 / 辅导<br/>teacher-question-routes.ts<br/>wrong-analysis-routes.ts、tutor-routes.ts"]
        TUTOR["统一业务能力 Tutor<br/>ai.ts / createTutor"]
        RULES["模型业务规则与证据校验<br/>各 *-analysis.ts、practice-generation.ts<br/>answer-evidence.ts、homework-arithmetic.ts"]
        RUN["一次模型调用与重试<br/>ai.ts / runAgent、runAgentAttempt<br/>grading-timeouts.ts"]
        CONFIG["当前模型、level 与凭据<br/>model-settings.ts、tutor-models.ts<br/>codex-login.ts、codex-auth.ts"]
        STORE["SQLite 访问与条件写入<br/>store.ts"]
        IMAGES["附件处理与截图<br/>uploads.ts、exam-pages.ts<br/>question-images.ts"]
        STATS["错题本与学习统计派生<br/>analytics.ts"]
        PDF["A4 PDF 渲染<br/>pdf.ts"]

        ROUTES -->|"上传入队 / 重新批改"| STORE
        ROUTES -.->|"wake 唤醒"| JOBS
        JOBS -->|"认领、续租、完成"| STORE
        JOBS --> TUTOR
        JOBS --> RESULTS
        RESULTS -->|"返回匹配和重批差异"| JOBS
        ROUTES --> GEN
        JOBS -.->|"周期复练检查"| GEN
        ROUTES --> DIRECT
        GEN --> TUTOR
        DIRECT --> TUTOR
        TUTOR --> RULES
        RULES --> RUN
        TUTOR --> RUN
        CONFIG -.->|"任务开始时取得模型实例"| TUTOR
        ROUTES -->|"模型设置 / Codex 授权"| CONFIG
        TUTOR --> IMAGES
        ROUTES --> IMAGES
        GEN --> STORE
        DIRECT --> STORE
        ROUTES -->|"读取试卷、练习和作答"| STORE
        ROUTES -->|"传入记录快照"| STATS
        ROUTES -->|"传入已保存的 Worksheet"| PDF
    end

    subgraph DEPENDENCIES["模型执行与主机资源"]
        PI["Pi Agent Core + pi-ai<br/>Agent、streamSimple、provider"]
        MODEL["OpenAI Codex<br/>或已配置的本地模型"]
        DB[("study.sqlite")]
        FILES[("attachments/ 原卷")]
        CHROME["本机 Chromium / Edge / Chrome"]
    end

    ROUTES -->|"浏览器和 App 均加载 client/<br/>HTML / JS / CSS：no-store"| UI
    SHELL -->|"仅匿名 GET /api/session 探测使用精确 CORS"| ROUTES
    SHELL -.->|"原生保存地址后导航至电脑 HTTPS 页面"| UI
    API -->|"同源业务 API<br/>浏览器 Cookie / App 内存 Bearer"| ROUTES
    RUN --> PI --> MODEL
    STORE --> DB
    IMAGES --> FILES
    PDF --> CHROME
```

图中展示主要调用和数据流。路由从 Store 读取快照再传给统计或 PDF 模块；`analytics.ts` 和 `pdf.ts` 自身不访问数据库。

装配入口是 [server/src/app.ts](server/src/app.ts)：它创建 Store、凭据管理器、模型设置、认证、练习生成器和批改任务执行器，再把同一个实例传给相关路由。该文件同时向浏览器和 App WebView 提供 `client/` 的静态资源，`security.ts` 为 HTML、JavaScript 和 CSS 设置 `Cache-Control: no-store`。当前客户端无需独立前端服务；修改 `client/` 后刷新页面即可取得新版。

启动入口是 [server/src/main.ts](server/src/main.ts)：负责端口、启动日志和退出信号。`Server runtime` 日志记录 PID、启动时间、源码目录、`server/src/*.ts` 的 SHA-256 指纹以及图片超时配置，供核对运行版本。

## 2. 目录与文件职责

### 2.1 客户端

| 文件 | 负责什么 |
|---|---|
| [client/index.html](client/index.html)、[styles.css](client/styles.css) | 页面骨架、导航、手机与电脑布局 |
| [client/app.js](client/app.js) | Hash 路由、登录态、页面数据加载、过期响应保护、离页清理 |
| [client/api.js](client/api.js) | 浏览器/App 统一请求、会话代次与取消、受保护图片/PDF、认证 Fetch SSE、上传幂等编号 |
| [client/platform.js](client/platform.js) | 原生能力注入点；普通浏览器返回空适配器 |
| [client/connection.js](client/connection.js) | 远程业务页的「服务连接」与「刷新页面」入口，离页前检查未提交内容；地址探测与保存由本地壳负责 |
| [client/photo-input.js](client/photo-input.js) | 上传页共用的原生拍照、相册按钮及文件回传 |
| [client/papers.js](client/papers.js) | 上传和排序原卷、批改详情、状态监听、改判/忽略、重批及差异展示 |
| [client/dashboard.js](client/dashboard.js) | 总览、Canvas 曲线与表格、错题筛选、题型/错因统计、逐题重分析 |
| [client/teacher-collection.js](client/teacher-collection.js) | 老师已批改原卷上传、框选收录、图片分析与重试、原答和订正展示 |
| [client/question-image.js](client/question-image.js) | 共用原卷/截图预览、框选交互、保存截图区域 |
| [client/worksheets.js](client/worksheets.js) | 自选错题和自动复练、出题、PDF 入口、在线作答和评分复核 |
| [client/tutor.js](client/tutor.js) | 对话、流式显示、停止生成、离页取消 |
| [client/model-settings.js](client/model-settings.js) | 模型与推理级别配置、Codex 授权交互及轮询 |
| [client/ui.js](client/ui.js) | 标签、表单绑定、转义、日期/分数、表格和删除确认等公共界面功能 |

### 2.2 服务端接入、调度与存储

| 文件 | 核心入口 / 职责 |
|---|---|
| [server/src/main.ts](server/src/main.ts) | 进程启动、源码指纹、监听端口、退出信号 |
| [server/src/app.ts](server/src/app.ts) | `buildApp()` 装配依赖、注册路由、静态资源和关闭钩子 |
| [server/src/security.ts](server/src/security.ts) | 学生/复核人口令登录、浏览器 Cookie / App Bearer 隔离；本地壳匿名探测的精确 CORS、业务同源校验、权限、登录限流及 CSP |
| [server/src/http.ts](server/src/http.ts) | 输入解析、HTTP 错误、试卷对外视图、SSE 和文件响应头 |
| [server/src/contracts.ts](server/src/contracts.ts) | 试卷、题目、练习、分析结果等类型与 Zod 约束 |
| [server/src/store.ts](server/src/store.ts) | SQLite 读写、原子认领、租约、版本条件更新、批改历史、排期去重 |
| [server/src/exam-routes.ts](server/src/exam-routes.ts) | 原卷上传、状态查询/事件流、改判、重批和删除 |
| [server/src/jobs.ts](server/src/jobs.ts) | `wake / tick` 执行试卷队列；续租、整卷预算、完成保存及周期复练检查 |
| [server/src/worksheet-generation.ts](server/src/worksheet-generation.ts) | 单份出题互斥、目标选择、分批串行、源记录复查、整卷落库 |
| [server/src/worksheet-routes.ts](server/src/worksheet-routes.ts) | 出题 HTTP 入口、在线作答、复核评分、PDF 权限和下载 |
| [server/src/teacher-question-routes.ts](server/src/teacher-question-routes.ts) | 老师卷保存、框选收录、同题分析去重、裁剪和成功后写回 |
| [server/src/wrong-analysis-routes.ts](server/src/wrong-analysis-routes.ts) | 文字错题重分析、取原记录、同题去重、并发修改检查和保存 |
| [server/src/tutor-routes.ts](server/src/tutor-routes.ts) | 辅导入口、并发上限、题目上下文、SSE 与取消 |

### 2.3 模型、规则与图像

| 文件 | 负责什么 |
|---|---|
| [server/src/ai.ts](server/src/ai.ts) | `Tutor`、`createTutor()`；整卷/逐页编排、数学独立复核；`runAgent()` 重试和 `runAgentAttempt()` 单次执行 |
| [server/src/grading-timeouts.ts](server/src/grading-timeouts.ts) | 图片首次等待、活动续期、最长时限、配置验证及请求日志类型 |
| [server/src/tutor-models.ts](server/src/tutor-models.ts) | 模型定义、Pi provider、level 校验、授权检查、Codex 地址及重定向限制 |
| [server/src/model-settings.ts](server/src/model-settings.ts) | 保存模型选择，维护当前 Tutor，探测授权状态 |
| [server/src/codex-login.ts](server/src/codex-login.ts) | OpenAI Codex OAuth 授权流程、授权状态、超时和关闭取消 |
| [server/src/codex-auth.ts](server/src/codex-auth.ts) | 主机凭据读取、文件锁协调刷新、原子保存 |
| [server/src/tutor-error.ts](server/src/tutor-error.ts) | 可安全展示给用户的模型业务错误 |
| [server/src/uploads.ts](server/src/uploads.ts) | 上传数量/大小/格式校验、保存原附件、失败清理 |
| [server/src/exam-pages.ts](server/src/exam-pages.ts) | 图片方向和尺寸归一化、PDF 展页、模型页图及清晰局部图 |
| [server/src/question-images.ts](server/src/question-images.ts) | 题目截图和原页读取、按区域裁剪、保存人工调整的区域 |
| [server/src/answer-evidence.ts](server/src/answer-evidence.ts) | 区分原作答与订正，检查过程问题是否能引用原作答证据 |
| [server/src/homework-arithmetic.ts](server/src/homework-arithmetic.ts) | 对支持的明确算式进行程序计算核查，补充模型判断 |
| [server/src/exam-results.ts](server/src/exam-results.ts) | 错题口径、明确分值与得分核实、关联练习题匹配 |
| [server/src/exam-regrade.ts](server/src/exam-regrade.ts) | 新旧结果匹配、保留题目身份和人工设置、生成重批差异 |
| [server/src/teacher-question-analysis.ts](server/src/teacher-question-analysis.ts) | 框选图提示词、原答/订正/批注识别、错因和过程证据校验 |
| [server/src/wrong-answer-analysis.ts](server/src/wrong-answer-analysis.ts) | 已保存文字的错因、过程、订正和题面问题分析 |
| [server/src/practice.ts](server/src/practice.ts) | 考点结构、选题目标、正式题目组装、避重和固定答案匹配 |
| [server/src/practice-generation.ts](server/src/practice-generation.ts) | 每批先生成新题，再独立解题核验，比较答案和目标覆盖 |
| [server/src/analytics.ts](server/src/analytics.ts) | 从原卷与练习作答派生错题本、复练进度和独立短测趋势 |
| [server/src/pdf.ts](server/src/pdf.ts) | 已保存练习卷 → HTML → 本机浏览器 → A4 PDF |

Pi 对应仓库中的 [packages/agent](../../packages/agent) 与 [packages/ai](../../packages/ai)。本应用通过 [server/package.json](server/package.json) 固定依赖已安装的 `@earendil-works/pi-agent-core` 和 `@earendil-works/pi-ai` 1.5.2；运行时加载 `server/node_modules` 中的包。直接修改根仓库的 Pi 源码不会自动替换本应用已安装的包。

### 2.4 手机原生容器

| 文件 / 目录 | 职责 |
|---|---|
| [mobile/shell/](mobile/shell/) | 本地连接/错误页，校验 HTTPS 地址、匿名探测 `/api/session`，调用原生连接接口 |
| [mobile/vite.config.js](mobile/vite.config.js) | 只构建 `native-runtime.js` 并复制本地 `shell/`；检查不包含 `client/` 业务代码 |
| [mobile/src/main.js](mobile/src/main.js) | 原生运行时构建入口，不导入 `client/app.js` |
| [mobile/src/native-runtime.js](mobile/src/native-runtime.js) | Camera 原图、文件缓存、认证 PDF 下载、预览/分享、外链及生命周期 |
| [mobile/capacitor.config.json](mobile/capacitor.config.json) | App ID、名称、壳资源目录、最低 WebView 版本和 `HuStudyShell/1` 附加 UA |
| [MainActivity.java](mobile/android/app/src/main/java/cn/huxueban/coach/MainActivity.java)、[HuStudyShellPlugin.java](mobile/android/app/src/main/java/cn/huxueban/coach/HuStudyShellPlugin.java) | Android 启动、地址存储、壳接口和文档开始时的桥接注入 |
| [HuStudyWebViewClient.java](mobile/android/app/src/main/java/cn/huxueban/coach/HuStudyWebViewClient.java)、[ServerOrigin.java](mobile/android/app/src/main/java/cn/huxueban/coach/ServerOrigin.java) | Android HTTPS 地址解析、精确来源导航和加载失败处理 |
| [HuStudyShellViewController.swift](mobile/ios/App/App/HuStudyShellViewController.swift)、[HuStudyShellPlugin.swift](mobile/ios/App/App/HuStudyShellPlugin.swift) | iOS 容器初始化、地址存储、壳接口和 document-start 桥接注入 |
| [HuStudyWebViewDelegate.swift](mobile/ios/App/App/HuStudyWebViewDelegate.swift)、[HuStudyServerOrigin.swift](mobile/ios/App/App/HuStudyServerOrigin.swift) | iOS 精确来源导航、桥消息来源检查、HTTPS 地址解析和加载失败处理 |
| [mobile/android/](mobile/android/)、[mobile/ios/](mobile/ios/) | 原生工程、权限、CA 信任设置、图标及隐私声明；iOS 在 Mac 构建签名 |

当前壳版本为 `0.2.0`，两端构建号为 `2`。安装包只含连接/错误页与桥接运行时，原生层读取本地保存的 HTTPS 地址后加载电脑提供的整站。Android 使用 `SharedPreferences`，iOS 使用 `UserDefaults` 保存地址，不保存登录 token。原生代码在文档开始时注入桥接，再执行服务端业务脚本；导航以协议、主机和端口共同限定信任范围，TLS 或主页加载失败则回本地连接页。

从旧版内置页面升级需要重新安装一次；之后业务页面更新只需 App「刷新页面」，新增原生能力、权限或本地壳变更才需重打包。模型、数据库及出题仍在电脑。无法安装 APK 的 HarmonyOS 7 所需 ArkWeb/ArkTS 原生壳尚未实现。

## 3. 多任务与多试卷如何调度

### 3.1 各类任务的并发边界

以下上限均针对**一个 server 进程**。HTTP 服务可以同时接收请求，但每类业务有自己的控制方式。

| 任务 | 单进程并发 | 忙时行为 | 是否进入持久化队列 |
|---|---:|---|---|
| 整份原卷自动批改 | 1 份 | 后续试卷留在 SQLite 等待 | 是，`exams.status=queued` |
| 同一份试卷的页面 | 逐页分支 1 页；整卷分支 1 次合并请求 | 逐页时顺序执行；数学本页识别、复核完成后才进下一页 | 页面没有独立队列 |
| 手动/周期练习生成 | 合计 1 份 | 返回 429；周期任务后续检查再尝试 | 否 |
| 一份练习的出题批次 | 1 批 | 每批最多 6 题，批次串行 | 否 |
| 框选图片分析 | 同一道题 1 次 | 同题返回 429；不同题没有统一总上限 | 否 |
| 文字错题重分析 | 同一来源、同一道题 1 次 | 同题返回 429；不同题没有统一总上限 | 否 |
| 辅导对话 | 合计 2 路 | 第 3 路返回 429 | 否 |
| PDF 输出 | 未设置项目级总上限 | 每请求启动和关闭独立浏览器 | 否 |

对应控制变量：`jobs.ts` 的 `active`；`worksheet-generation.ts` 的 `active`；两类分析路由的 `inFlight Set`；`tutor-routes.ts` 的 `inFlight` 计数。

**整卷批改并发为 1，不等于全服务同时只调用一次模型。** 批改、出题、异题分析和两路对话能够重叠。当前没有覆盖所有模型请求的全局并发池、统一优先级或公平调度器。

`jobs.ts` 内的 `scheduled` 与批改 `active` 分开：周期复练检查可以与批改并行；实际出题仍须经过同一个练习生成器，和手动出题互斥。它每轮依次检查语文、数学、英语，检查最近一个上海时间周日 19:00 周期，完成后至少 5 分钟再检查。数据库周期键和删除排期记录防止同周期重复发卷。

### 3.2 多试卷队列的具体顺序

`Store.claimExam()` 使用单条 `UPDATE ... RETURNING` 原子认领：

1. 候选是 `queued`，或租约已过期的 `processing`。
2. 按 `created_at, id` 选择一份。
3. 写成 `processing`，同时分配新的 `lease_id` 和 `lease_until`。
4. `jobs.tick()` 等待该份 `Tutor.mark()` 和保存完成，才继续认领下一份。

排序使用**试卷原始创建时间**。旧试卷重新批改时创建时间不变，可能排在新上传试卷之前；当前没有手工调整队列顺序的入口。

例如 Codex 下有 A 数学卷、B 英语卷、C 语文卷，按原始创建时间排序：

```text
A 页1识别 → A 页1独立复核 → A 页2识别 → A 页2独立复核
→ A 整卷保存
→ B 页1识别 → B 页2识别 → B 整卷保存
→ C 逐页识别 → C 整卷保存

与此同时，可以接收新上传、查询状态、出题、异题分析和辅导对话。
```

对于非数学且未开启结构化批改的本地视觉模型，`markExam()` 另有整卷页图合并请求分支；Codex、数学和结构化批改分支均逐页执行。

### 3.3 试卷状态、租约与恢复

```mermaid
stateDiagram-v2
    [*] --> queued: 自动批改上传成功
    queued --> processing: 原子认领并分配租约
    processing --> published: 返回题目并完成保存
    processing --> review: 当前模型不支持图片
    processing --> failed: 致命错误或整卷无结果
    processing --> queued: 正常关闭后重新入队
    processing --> processing: 租约过期后重新认领
    failed --> queued: 重新批改
    review --> queued: 配置模型后重新批改
    published --> queued: 确认重新批改
```

`published` 可以包含待确认题，不表示每道题均已确定对错。老师已批改原卷的上传直接保存为 `source=teacher, status=published`，不进入该自动批改状态链。

| 机制 | 作用及代码 |
|---|---|
| 6 分钟租约 | `store.ts / claimExam()` 授予当前执行器临时任务归属 |
| 每 60 秒心跳 | `jobs.ts` 调用 `renewExamLease()`；模型仍在等待时也会续租 |
| 条件续租和保存 | 要求仍为 `processing`、`lease_id` 相同且租约未过期 |
| 丢失租约 | 中止本地任务，丢弃结果；旧执行器不能覆盖新执行器的结果 |
| 正常关闭 | `main.ts → app.close() → jobs.stop()`；取消批改并尝试把当前卷重新入队 |
| 强制结束或主机崩溃 | 可能留下 `processing`；租约到期后重新认领 |
| 页级结果 | 当前轮内存中累计，整卷结束后统一保存；没有逐页持久化断点 |

因此，进程重启后通常重新处理当前整份试卷，不从中断页继续。租约避免失效执行器写回，但故障恢复时仍可能重复调用模型。

SQLite 的认领和租约对多个执行器有争抢保护，多进程可以各取不同试卷。但并发计数、同题去重和模型设置缓存都是进程内状态。**当前部署以单 server 实例为准**，图中没有假设已实现跨实例统一资源限额。

## 4. 交互时序：上传、多试卷调度和状态显示

相关文件：[papers.js](client/papers.js)、[exam-routes.ts](server/src/exam-routes.ts)、[uploads.ts](server/src/uploads.ts)、[jobs.ts](server/src/jobs.ts)、[store.ts](server/src/store.ts)。

```mermaid
sequenceDiagram
    participant C as 浏览器 / papers.js
    participant R as exam-routes.ts
    participant U as uploads.ts
    participant S as store.ts / SQLite
    participant J as jobs.ts
    participant T as Tutor.mark / ai.ts

    C->>R: POST /api/exams，试卷 A + 幂等编号
    R->>U: 校验并保存原附件
    U-->>R: StoredAttachment[]
    R->>S: createExam(A, queued)
    R->>J: wake()
    J->>S: claimExam()
    S-->>J: A + leaseId
    J->>T: mark(A, signal)
    R-->>C: 202 已受理，不等待批改完成

    par A 完成并保存
        T-->>J: A 的整卷结果
        J->>S: finishExam(A, leaseId)，检查任务归属
        J->>J: finally 停止本卷心跳
    and A 批改期间的租约维护
        loop 每 60 秒，直到当前任务结束
            J->>S: renewExamLease(A, leaseId)
        end
    and 接收另一份试卷 B
        C->>R: POST /api/exams，试卷 B
        R->>U: 校验并保存附件
        R->>S: createExam(B, queued)
        R->>J: wake()
        Note over J: active 已存在，不启动第二个批改循环
        R-->>C: 202，B 等待认领
    and 浏览器查看状态
        C->>R: GET /api/exams/A/events
        loop 每 700 ms 检查数据库
            R->>S: getExam(A)
            R-->>C: 状态变化时 SSE status
        end
    end

    J->>S: claimExam()
    S-->>J: 下一份可执行试卷，例如 B
    J->>T: mark(B, signal)
```

图中 `par` 表示异步操作可以在模型等待期间交错进行，不表示创建了多个批改线程。示例假定首次 `wake()` 时执行器空闲，且没有其他更早的候选卷。

客户端 `api.watchExam()` 使用带认证的 Fetch 读取 SSE，浏览器和 App 共用。服务端状态连接 90 秒后结束，客户端在 3 秒后重连；另每 12 秒 GET 详情作兜底。离页取消连接和轮询。界面收到的是**试卷状态**，当前没有逐页百分比或模型 token 推送；模型活动日志写入服务日志，租约心跳也不会作为页面进度发送。

重新批改沿用同一个队列：

```text
POST /api/exams/:id/retry
→ 校验权限、模型及当前状态；已发布卷要求确认
→ Store.queueExam() 按 revision 条件更新，保留原结果，状态改为 queued
→ jobs.ts 认领并批改
→ exam-regrade.ts / compareRegrade() 对齐新旧题目
→ finishExam() 事务保存结果、批改历史和重批差异
```

匹配题目保留原 item ID、忽略设置和需要保留的人工截图；未匹配的旧题保留，并记录页面异常。重新批改期间仍可读取上一版已发布结果。

## 5. 交互时序：数学逐页识别、复核与动态超时

相关文件：[ai.ts](server/src/ai.ts)、[exam-pages.ts](server/src/exam-pages.ts)、[grading-timeouts.ts](server/src/grading-timeouts.ts)、[tutor-models.ts](server/src/tutor-models.ts)。

```mermaid
sequenceDiagram
    participant J as jobs.ts
    participant T as markExam / ai.ts
    participant I as exam-pages.ts
    participant R as runAgent / ai.ts
    participant W as grading-timeouts.ts
    participant P as Pi Agent / pi-ai
    participant M as 配置的模型

    J->>T: mark(exam, signal)，本卷固定一个 Tutor
    T->>I: prepareExamPages(原附件)
    I-->>T: 按附件顺序展开的页图
    loop 逐页串行
        T->>R: 本页识别，phase=recognition
        R->>W: 创建本次尝试的 watchdog
        R->>P: 新建 Agent，streamSimple
        P->>M: 系统规则 + 本页图
        loop 收到网络数据或模型活动
            M-->>P: 响应数据
            P-->>R: 数据块 / SSE / 文字或推理增量
            R->>W: activity() 续期
        end
        opt 首次等待或停滞超时
            W-->>R: abort + 超时类别
            R->>R: 关闭当前连接，等待可取消的 1 秒
            R->>P: 相同步骤最多重试一次，使用新的 watchdog
            P->>M: 重新提交本步骤
            M-->>P: 响应
        end
        P-->>R: 模型结果
        R-->>T: JSON 文本
        T->>T: validatedDraft / toMarkingItem 校验
        opt 数学独立复核
            T->>I: prepareExamDetails(本页区域)
            I-->>T: 本页清晰局部图
            T->>T: 附上已展开 pages 中可用的相邻页
            T->>R: phase=verification，重新读题求解
            Note over T,R: 不发送第一轮判定和参考答案；每次请求适用相同超时策略
            R-->>T: 独立复核结果
            T->>T: reconcileMathReview 对齐两轮题目
        end
    end
    T->>T: 对支持的算式执行 verifyArithmetic
    T-->>J: 整卷 MarkingItem[]
    J->>J: 分值核实、关联练习匹配或重批差异
    Note over J: 最后统一写库；循环内结果尚未逐页持久化
```

上图展示识别成功（包括重试成功）后继续复核的主路径；最终未成功的请求按下述异常规则处理。

首次识别与数学复核都通过 `runAgent()`。外层函数负责最多一次自动重试，`runAgentAttempt()` 负责单次 Pi Agent、活动检测、请求日志和连接清理。复核使用第一轮定位来选局部图，但没有把第一轮判定作为答案提示。

超时与租约分开计算：

| 范围 | 当前默认规则 |
|---|---|
| 图片请求首次等待 | 20 分钟；早期连接保活不缩短该额度 |
| 图片请求停滞 | 每次收到活动后重新计算 10 分钟等待 |
| 图片单次尝试上限 | 60 分钟；持续保活也不能无限延长 |
| 图片自动重试 | 仅首次等待或停滞超时重试一次；达到最长时限、外部取消、授权/额度错误不因此重试 |
| Pi / HTTP 传输 | 图片请求显式对齐 Pi 时限，使用独立 Undici 连接，由 watchdog 管理响应等待 |
| 整卷预算 | 页数预算 ×（每页轮数 × 图片请求预算 + 每页 60 秒开销） |
| 图片请求预算 | 最长时限 × 2 次尝试 + 1 秒间隔 |
| 轮数和页数估计 | 数学每页 2 轮，其他科目 1 轮；照片按附件数，含 PDF 时按最多 12 页保守估算 |
| 任务归属 | 另由 6 分钟租约、每 60 秒续租维护 |

整卷预算是最坏情况下的兜底，成功立即进入后续步骤。三个图片时限通过 `TUTOR_GRADING_FIRST_RESPONSE_MINUTES`、`TUTOR_GRADING_IDLE_MINUTES`、`TUTOR_GRADING_MAX_REQUEST_MINUTES` 配置，修改后重启。

局部失败处理也有层次：

- 首次识别的可处理输出错误或图片超时，按页保留待确认占位，能够继续其他页。
- 数学独立复核失败，保留已识别题干和原答，将相应题目转待确认。
- Codex 首次批改一页可用结果也没有时，仍可能整体失败；服务关闭、整卷期限、租约丢失也会中止本轮。
- 首次等待、停滞、最长时限的具体原因和页码/阶段写入 `Grading model request` 日志。单请求重试不等于重新上传整卷。

## 6. 交互时序：老师卷框选收录与单题分析

这条入口与自动批改独立。相关文件：[teacher-collection.js](client/teacher-collection.js)、[teacher-question-routes.ts](server/src/teacher-question-routes.ts)、[question-images.ts](server/src/question-images.ts)、[teacher-question-analysis.ts](server/src/teacher-question-analysis.ts)。

```mermaid
sequenceDiagram
    participant C as teacher-collection.js
    participant R as teacher-question-routes.ts
    participant S as store.ts / SQLite
    participant I as question-images.ts
    participant A as teacher-question-analysis.ts
    participant T as Tutor / runAgent / ai.ts

    C->>R: POST /api/teacher-papers，老师已批改照片
    R->>S: 保存原卷，source=teacher，published
    R-->>C: 202，原卷编号；不进入 jobs 队列
    C->>R: POST /:id/items，page + region + requestId
    R->>S: 保存框选题，teacherAnalysis=pending
    R-->>C: 201，错题已收录
    opt 视觉模型可用时自动分析，或用户稍后点击分析
        C->>R: PUT /:id/items/:itemId/analysis
        R->>R: 同一道题 inFlight 去重
        R->>I: 从原卷按保存区域裁剪 JPEG
        I-->>R: 局部图片
        R->>T: analyzeTeacherQuestion(image, signal)
        T->>A: 组织科目、知识点和识别规则
        A->>T: runAgent(规则，文字 + 图片)
        T-->>A: 模型 JSON 文本
        A->>A: 区分原答 / 订正 / 批注，核实错因和过程证据
        A-->>T: 结构化分析
        T-->>R: 返回该题分析
        R->>S: 重读该题并核对位置，成功后保存 complete
        R-->>C: 返回新结果，刷新错题本
    end
    Note over R,S: 分析失败时保留已有原卷和框选记录，可重试
```

框选保存的是原附件、页码与归一化 `imageRegion`，没有立即为每道题另存裁剪文件。分析或查看截图时才从原附件裁剪。尚未分析的题可以显示在错题本，但不能作为已识别题干生成复练。

`inFlight` 只阻止同题重复分析，异题可并行。路由同时监听客户端断开，并使用图片请求预算加 20 秒作为外层时限；内部仍采用第 5 节的动态等待规则。

已有自动批改错题或练习错题的“重新分析”使用另一条文字链路：

```text
client/dashboard.js
→ POST /api/wrong-answers/analysis
→ wrong-analysis-routes.ts 从 Store 取得题干、原答、参考依据和订正
→ 同题 inFlight 去重
→ Tutor.analyzeWrongAnswer()
→ wrong-answer-analysis.ts 组织文字并校验模型证据
→ 重读记录，检查输入、原判定、分数和前次分析未被并发改动
→ Store 保存分析；有冲突返回 409
```

文字重分析不发送原卷图片，不进入整卷队列，也不会重新启动原卷批改。它的路由外层时限为 200 秒，当前文字请求内层为 180 秒。老师框选题的“重新分析”仍走上图的图片分析入口。

## 7. 交互时序：动态出题、独立验题与 PDF

相关文件：[worksheet-routes.ts](server/src/worksheet-routes.ts)、[worksheet-generation.ts](server/src/worksheet-generation.ts)、[practice.ts](server/src/practice.ts)、[practice-generation.ts](server/src/practice-generation.ts)、[pdf.ts](server/src/pdf.ts)。

```mermaid
sequenceDiagram
    participant C as worksheets.js
    participant R as worksheet-routes.ts
    participant G as worksheet-generation.ts
    participant P as practice.ts
    participant V as practice-generation.ts
    participant T as Tutor / runAgent / ai.ts
    participant S as store.ts
    participant F as pdf.ts / Chromium

    C->>R: POST /api/worksheets，科目、模式、可选 wrongIds
    R->>G: generate()
    alt 已有手动或周期生成任务
        G-->>R: 429，不入队
        R-->>C: 稍后重试
    else 生成器空闲
        G->>S: 读取错题与练习历史
        G->>P: selectPracticeTargets()
        loop 每批最多 6 题，批次串行
            Note over G,T: 每批的生成和验题共用 150 秒截止时间
            G->>T: generatePractice(batch)
            T->>V: generateVerifiedPractice()
            V->>T: runAgent(GENERATE，目标和避重材料)
            T-->>V: 新题和候选答案
            V->>T: runAgent(VERIFY，新题和目标)
            Note over V,T: 验题输入不包含候选答案，重新独立求解
            T-->>V: 有效性、独立答案、解析和评分依据
            V->>V: 检查目标覆盖与答案一致性
            V-->>T: 本批草稿
            T-->>G: generatePractice 返回
        end
        G->>S: 重读练习历史
        opt 错题复练模式
            G->>S: 重读错题，检查源记录未变化
        end
        G->>P: materializePractice()，正式组装和避重
        G->>S: addWorksheet()，完整成功后保存
        G-->>R: Worksheet
        R-->>C: 201，练习卷编号
    end
    opt 导出已保存练习卷
        C->>R: GET /api/worksheets/:id/pdf/:variant
        R->>R: requireRole() 身份检查
        R->>S: 读取 Worksheet
        R->>R: 按作答及关联纸卷状态校验答案卷权限
        R->>F: HTML 排版并生成 A4 PDF
        F-->>R: PDF Buffer，关闭浏览器
        R-->>C: inline 或 attachment 响应
    end
```

自动复练按原题内容去重并选最多 6 题；手动可按同一科目选择最多 40 条记录。选择 11 道原错题时分为 `6 + 5` 两批，通常产生“生成、验题、生成、验题”四次模型请求。独立短测使用固定考点结构，题目由模型动态生成。

全部批次成功、目标覆盖和避重通过后才保存正式练习卷。生成失败不保存半份卷，重启后不自动恢复本次 HTTP 出题进度。

PDF 从已保存的 Worksheet 即时生成，无模型调用、无 PDF 缓存，也不进入试卷队列。在线作答对固定答案直接匹配；需要人工复核的题先留 `score=null`，并不会自动发起一次模型批改。纸卷上传则回到第 4 节的整卷批改流程。

## 8. 交互时序：模型切换与辅导对话

### 8.1 模型切换何时生效

相关文件：[model-settings.js](client/model-settings.js)、[model-settings.ts](server/src/model-settings.ts)、[tutor-models.ts](server/src/tutor-models.ts)。

```mermaid
sequenceDiagram
    participant C as model-settings.js
    participant R as model-settings.ts
    participant F as ai.ts / tutor-models.ts
    participant S as store.ts
    participant J as jobs.ts 中已运行的任务

    Note over J: 已认领的试卷持有旧 Tutor
    C->>R: PUT /api/model-settings，provider / modelId / reasoningLevel
    R->>R: 检查复核人权限，校验模型与 level
    R->>F: createSelection() / createTutor()
    F-->>R: 新 Tutor
    R->>S: saveModelSettings()
    R->>R: current = 新选择
    R-->>C: 当前配置与授权状态
    Note over J: 当前整卷后续页面继续用原 Tutor
    J->>R: 下一份任务调用 getTutor()
    R-->>J: 新 Tutor
```

`getTutor()` 定义在 `app.ts`。整卷批改和整次练习生成开始时取得一次当前实例，期间不切换；后续开始的请求或下一份认领的试卷才使用新选择。图片超时参数来自启动环境，不是网页热更新配置。

访问应用的口令登录与 OpenAI 账号授权是两套流程：前者由 `security.ts` 管理 Cookie 或 Bearer/SQLite 会话；后者由 `codex-login.ts → Pi OAuth → codex-auth.ts` 管理。Codex 凭据只在主机保存，授权文件优先使用显式配置，其次已有 Pi 授权文件，否则使用数据目录文件。

### 8.2 对话如何逐段返回与停止

相关文件：[tutor.js](client/tutor.js)、[tutor-routes.ts](server/src/tutor-routes.ts)、[ai.ts](server/src/ai.ts)、[http.ts](server/src/http.ts)。

```mermaid
sequenceDiagram
    participant C as client/tutor.js
    participant R as tutor-routes.ts
    participant S as store.ts
    participant T as discuss / runAgent / ai.ts
    participant M as Pi / 模型

    C->>R: POST /api/tutor，本轮提问与近期对话
    R->>R: 鉴权、最多两路并发检查
    opt 指定试卷及题目
        R->>S: 读取可访问的题目和最新分析
        S-->>R: 题干、原答、判定、过程问题等
    end
    R->>R: openEventStream()
    R->>T: talk(input, onText, signal)
    T->>T: 组织科目、题目和近期对话
    T->>M: runAgent，新的 Agent，tools 为空
    loop 模型文字增量
        M-->>T: text_delta
        T-->>R: onText(delta)
        R-->>C: SSE delta，逐段显示
    end
    alt 正常完成
        R-->>C: SSE done
    else 用户停止、离页或连接断开
        C->>R: 取消 Fetch / 关闭连接
        R->>T: abort
    else 超时或模型异常
        R-->>C: SSE fault
    end
    R->>R: finally 释放并发名额
```

对话外层默认 120 秒；`tutor-routes.ts` 还会在客户端发送缓冲超过 256000 字节时取消操作。对话历史保存在当前浏览器页面的 `chats Map`，不写入 SQLite；刷新页面后不保留该页面内的历史。

## 9. 数据保存边界与审阅入口

| 数据 | 保存方式 / 查看入口 |
|---|---|
| 原卷、题目结果、框选区域 | `study.sqlite / exams`，原附件位于 `attachments/` |
| 批改历史及重批差异 | `grade_revisions` 保存发布/改判快照；`exam_regrades` 仅在重批完成时保存差异 |
| 练习与在线作答 | `worksheets`，由 Store 管理 Worksheet 和 Attempt |
| 会话、模型选择、周期去重 | `sessions`、`model_settings`、排期键及删除排期记录 |
| 错题本、复练掌握情况、趋势 | `analytics.analyze()` 根据试卷和练习记录实时派生，没有独立错题表 |
| 原题截图 | 保存位置元数据，查看/分析时从原附件裁剪 |
| PDF | 按请求生成 Buffer，不作为数据库里的独立文件缓存 |
| 正在批改的页级中间结果 | 当前进程内存；整卷完成才持久化 |
| 出题/单题分析的执行状态 | 进程内 Promise、Set 或计数器；不具备通用持久化任务恢复 |
| 聊天历史 | 当前客户端页面内存 |
| App 服务地址 | Android `SharedPreferences` / iOS `UserDefaults`，仅地址持久保存 |
| App 登录 token | 当前页面内存；刷新、退出或页面被系统结束后重新登录，不回退使用浏览器 Cookie |

默认数据根目录是 `server/data/`，可由 `TUTOR_DATA_DIR` 改变。应用按同一份学生学习数据提供手机和电脑访问；当前没有按用户拆分的调度队列。

审阅时可按以下路径定位：

| 想确认的问题 | 优先阅读 |
|---|---|
| 为什么某份卷还在等待，先批哪一份 | `jobs.tick()` → `Store.claimExam()` |
| 租约为什么丢失，能否写回结果 | `renewExamLease() / finishExam()` → `jobs.ts` 的取消处理 |
| 一页为何慢、是否重试、发生在哪轮 | `runAgent / runAgentAttempt` → `grading-timeouts.ts` → 模型请求日志 |
| 数学复核如何保持独立、怎样处理未确认题 | `markExam / reviewMathPage / reconcileMathReview` |
| 为什么重批后保留旧题或显示 diff | `exam-regrade.ts / compareRegrade()` |
| 原答和蓝笔订正、过程错误如何区分 | `answer-evidence.ts`、两类 `*-analysis.ts` 与 `ai.ts` 提示词 |
| 错题数量为何与自动复练题数不同 | `analytics.ts` → `practice.ts / selectPracticeTargets()` |
| 11 道自选题如何生成、失败是否留半卷 | `worksheet-generation.ts` → `practice-generation.ts` |
| 模型配置何时生效 | `model-settings.ts` → 各任务取 `getTutor()` 的位置 |
| 服务是否加载当前源码 | `main.ts` 的 `Server runtime / sourceHash` 与监听进程 |

当前回归验证入口位于 [server/test/workflow.test.ts](server/test/workflow.test.ts)、[grading-timeouts.test.ts](server/test/grading-timeouts.test.ts)、[grading-runtime.test.ts](server/test/grading-runtime.test.ts)。手机接入另由 [mobile-security.test.ts](server/test/mobile-security.test.ts)、[mobile-client.test.mjs](server/test/mobile-client.test.mjs) 和 [client/test/api.test.js](client/test/api.test.js) 覆盖。执行方式见 README 的“验证”。

## 10. 交互时序：手机连接、认证资源与原生 PDF

```mermaid
sequenceDiagram
    participant L as mobile/shell 本地连接页
    participant N as Android / iOS 原生壳
    participant U as 电脑提供的 client 页面
    participant A as client/api.js
    participant S as server/security.ts
    participant R as 试卷与PDF路由
    participant OS as 手机系统

    OS->>N: 启动 App，读取本地保存的服务地址
    opt 未配置或需要修改地址
        N->>L: 显示本地连接/错误页
        L->>S: GET /api/session，mobile标识 + 本地Origin，无Cookie/Authorization
        S-->>L: 精确CORS，role=null
        L->>N: connect(确认的HTTPS origin)
        N->>N: 本地保存地址
    end
    N->>S: 导航至配置的电脑HTTPS地址，加载HTML
    alt TLS或主页加载失败
        N->>L: 重建本地连接页，显示错误并允许重试
    else 成功加载受信任页面
        S-->>U: HTML，Cache-Control:no-store
        N-->>U: document-start注入Capacitor及native-runtime.js
        U->>S: 加载电脑上的client JS/CSS，no-store
        U->>A: 学生/复核人口令登录
        A->>S: 同源POST /api/login，mobile标识 + HTTPS Origin
        S-->>A: sessionToken，仅App响应返回
        Note over A,S: token仅存当前页面内存；SQLite仅存哈希，12小时有效；不使用浏览器Cookie
        A->>R: 同源Fetch，Bearer + mobile标识，数据 / 图片 / SSE
        R-->>A: 受权限保护的结果
        opt 打开或分享练习卷
            U->>A: openDocument(path, action)
            A->>N: HTTPS URL + 认证头 + 当前会话signal
            N->>R: FileTransfer下载，Bearer + mobile标识 + 电脑HTTPS Origin
            R-->>N: PDF文件
            N->>N: 确认未切换服务或退出，保存缓存
            N->>OS: FileViewer预览 或 Share分享
        end
    end
```

只有本地连接页使用 Android `https://localhost` / iOS `capacitor://localhost`。服务端仅在配置 HTTPS `TUTOR_PUBLIC_ORIGIN` 后，为这两个精确来源的匿名 `GET /api/session` 和对应预检返回 CORS；不开放本地来源的登录、上传、图片、SSE 或 PDF 业务通道。

业务页面来自配置的电脑地址，API 与页面同源，不需要 CORS。请求中的 Origin 必须与 `TUTOR_PUBLIC_ORIGIN` 完全一致，含端口；同源 GET/HEAD 的 Fetch 没有 Origin 时，还必须携带浏览器生成的 `Sec-Fetch-Site: same-origin` 和 `Sec-Fetch-Mode: same-origin`。客户端因此使用 `mode: "same-origin"`；原生 FileTransfer 显式发送电脑 HTTPS Origin。服务端不接受 URL 中的会话 token，带 mobile 标识时仅按 Bearer 鉴权，不回退读取 Cookie，Host 校验保持精确匹配。

原生壳的附加 UA `HuStudyShell/1` 仅用于收紧页面 CSP 为 `frame-src 'none'`，防止框架继承原生桥；它不参与认证。普通浏览器保留 `frame-src 'self'` 用于同源 PDF 预览。脚本策略不放开 `unsafe-inline` 或 `unsafe-eval`；App PDF 通过原生下载和查看器打开。

每次切换服务、退出或建立新 App 会话都会推进客户端会话代次并取消旧请求。旧请求的成功结果和 401 都不能影响新连接；原生文件下载也在完成或失败后检查取消状态。切后台不取消已受理的整卷任务，恢复前台刷新服务端状态，同时保护未提交的表单。「刷新页面」重新取得电脑上的 HTML/JS/CSS，清除页面内存登录与未提交内容；「服务连接」返回本地设置页，保留原地址供编辑。
