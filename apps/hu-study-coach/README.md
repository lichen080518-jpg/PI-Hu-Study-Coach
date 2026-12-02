# 沪学伴

面向一名上海初中生的局域网辅导应用。手机 App 和电脑浏览器共用同一套页面，支持语文、数学、英语试卷批改复核、错题本、按题辅导、独立短测和 PDF 复练卷。

- `client/` 是浏览器界面，服务端同源提供静态文件。
- `mobile/` 是 Capacitor 原生壳，只内置连接/错误页和原生能力桥接。业务 HTML、JavaScript、CSS 从配置的电脑 HTTPS 地址加载，提供 Android/iOS 工程及拍照、相册、PDF 预览和分享。
- `server/` 是独立的 Node.js 服务，使用 Pi Agent Core、Fastify 和 SQLite。依赖版本由 `server/package-lock.json` 固定。

模块职责、任务并发、多试卷调度及关键交互时序见 [代码结构与运行流程](code_structure.md)。

## 本机启动

使用 Node.js 22.19 或更新版本。在仓库根目录执行以下 PowerShell 命令。

```powershell
Set-Location apps/hu-study-coach/server
npm ci --ignore-scripts
Copy-Item .env.example .env
```

在 `.env` 中填写两个不同的强口令 `TUTOR_REVIEWER_PASSCODE` 和 `TUTOR_STUDENT_PASSCODE`，长度至少 12 个字符。运行 `npm start` 后访问 `http://127.0.0.1:8787`。学生和复核人均可上传试卷、查看自动批改结果和完成练习。复核人可改判已识别的题目。

启动日志中的 `Server runtime` 记录进程号、启动时间、源码目录、`server/src/*.ts` 的 SHA-256 指纹 `sourceHash`，以及实际读取的图片超时配置。排查版本时应核对监听端口的进程号与该记录；源码保存后须重启进程才会加载。

### 接入 Pi 模型

复核人可在「模型设置」中选择 OpenAI Codex 或本机模型。使用 Codex 时可选择支持图片的模型及其推理级别，并在「授权 OpenAI Codex」完成 ChatGPT 登录。配置即时应用于后续批改、辅导和出题。选择 Codex 后，批改页图和相关参考资料会发送给 OpenAI，复练出题会发送所选错题的题干和错因。账号授权仅保存在主机。

可用 `TUTOR_MODEL_PROVIDER=openai-codex` 和 `TUTOR_CODEX_MODEL=gpt-6.1-sol` 设置首次启动的默认模型，并用 `TUTOR_CODEX_REASONING_LEVEL` 设置初始推理级别。Codex 授权优先使用本机 Pi 的 `auth.json`，也可用 `TUTOR_CODEX_AUTH_FILE` 指定授权文件。若主机尚无 Pi 授权文件，沪学伴将凭据保存在数据目录。

使用本机模型时，将实际模型 ID 填入 `.env` 的 `TUTOR_MODEL`，并用 `TUTOR_MODEL_BASE_URL` 配置 `/v1` API 地址。默认地址是 `http://127.0.0.1:11434/v1`。视觉模型还需设置 `TUTOR_MODEL_VISION=1`。支持 `json_schema` 响应格式的服务可设置 `TUTOR_MODEL_STRUCTURED_GRADING=1`，约束批改输出。配好后重启服务。上传时可附参考答案，例如 `第1题：x=3`。

原卷图像和 PDF 在主机转换，自动识别支持一次最多 12 个展开页。上传后分别检查答案和可辨认的原作答步骤。答案错误或过程有误的题都进入错题本，过程问题会列出卷面上的具体步骤和原因。图片上有明确分值时才记录分值，过程扣分需要有评分依据。复核人可从作业详情选择「重新批改」，系统直接使用已保存的原卷。重批完成后，详情页会标示判定、分值、过程问题等变化。

数学卷每页先识别，再使用原图局部和相邻页材料独立核验。重点检查负号、指数、分母、原式限制、验根及第一处错误。独立核验未完成的题会显示待确认。重复印刷题号按题干与位置区分。

图片模型采用活动感知等待。首次响应前默认等待 20 分钟，开始返回数据后，每次收到响应数据都会重新计算 10 分钟的空闲等待，早期连接保活不会缩短首次等待额度。单次请求保留 60 分钟的最长时限。首次等待或空闲等待超时会自动重试当前步骤一次，达到最长时限或主动取消时不自动重试。整卷按页数、批改轮数及重试预算预留时间，任务租约持续续期。日志记录页码、识别或复核阶段、首次响应、活动次数与超时原因。

可在 `.env` 中配置 `TUTOR_GRADING_FIRST_RESPONSE_MINUTES`、`TUTOR_GRADING_IDLE_MINUTES` 和 `TUTOR_GRADING_MAX_REQUEST_MINUTES`，分别调整首次响应、空闲等待和单次请求最长分钟数。三项均须大于 0 且不超过 720 分钟，首次响应及空闲等待须小于或等于最长时限。修改后重启服务。此配置也用于框选图片的错题分析。

如通过自定义 HTTPS 兼容接口辅助纯文本对话，需设置 `TUTOR_ALLOW_CLOUD=1` 并填写该接口的 API 密钥。试卷图片使用已配置的本机视觉模型或已授权的 OpenAI Codex。需要断网运行时，使用本地模型。

PDF 由主机的 Chromium、Chrome 或 Edge 生成。可用 `TUTOR_CHROMIUM_PATH` 指定浏览器可执行文件。主机需要安装中文字形覆盖完整的字体，例如微软雅黑或 Noto Sans CJK SC。

### 局域网访问

1. 给常开主机保留固定内网 IP，配置本地 DNS，将 `tutor.home.arpa` 指向该 IP。
2. 将 `TUTOR_PUBLIC_ORIGIN` 设为 `https://tutor.home.arpa`，重启辅导服务。若调整 `TUTOR_PORT`，同步修改代理目标端口。
3. 在主机上执行 `caddy run --config Caddyfile.example --adapter caddyfile`。同一 Wi-Fi 的设备需信任 Caddy 的本地 CA。仅在主机防火墙开放局域网 HTTPS 入口。服务自身监听 `127.0.0.1`。
4. 手机和电脑打开同一个 HTTPS 地址。第一次连接应验证手机能拍照上传、两端能看到同一份批改结果并打开 PDF。

[Caddy 本地 HTTPS 配置](https://caddyserver.com/docs/automatic-https#local-https)

### Android / iOS App

手机 App 只内置连接/错误页。首次打开填写 `https://tutor.home.arpa` 等实际配置的电脑 HTTPS 地址，连接成功后加载电脑上的 `client/` 页面，再使用学生或复核人口令登录。地址保存在手机本地，可通过「服务连接」修改；手机中的 `127.0.0.1` 指手机自身。电脑服务、局域网 DNS、证书信任和防火墙需自行配置完成。

在仓库根目录执行以下命令，然后在 Android Studio 中生成 APK：

```powershell
Set-Location apps/hu-study-coach/mobile
npm ci --ignore-scripts
npm run sync:android
npm run open:android
```

Android Studio、JDK/SDK 要求、APK 位置、iOS 的 Mac 构建与签名步骤见 [手机 App 开发与打包](mobile/README.md)。浏览器继续使用 server 提供的原有网页。

当前壳版本为 `0.2.0`，构建号 `2`。从内置业务页面的旧版切换到此架构，需要重新生成并安装一次 APK。之后修改电脑上的 `client/`，在 App 点「刷新页面」即可加载新版，无需重新打 APK；服务端对 HTML、JavaScript、CSS 均发送 `Cache-Control: no-store`。新增原生能力、修改权限或壳本身时仍需重新打包。刷新会清除内存登录和未提交内容。

App 在文档开始执行时注入原生桥接，只允许配置 HTTPS 地址的同一协议、主机和端口留在原生 WebView 内。证书验证失败或主页加载失败会返回本地连接页。首次本地连接页仅能匿名探测 `/api/session`；加载远程页面后，业务请求与服务端同源，使用 `X-Hu-Study-Client: mobile` 和 Bearer 会话。App 会话仅保存在页面内存，页面重载或系统结束页面后需要重新登录，不能使用浏览器的 HttpOnly Cookie 代替。手机原图、错题截图、实时进度和 PDF 下载均携带对应会话；服务地址变更会清理本机登录状态并丢弃旧请求结果。OpenAI Codex 凭据仍只保存在电脑服务端，首次授权建议在电脑浏览器完成。

App 切后台后，已受理的整卷批改继续在电脑执行；回到前台重新获取状态。上传草稿和在线作答不会因恢复前台自动刷新而丢失。相机和相册用于添加原图；练习卷可通过系统分享保存，或在支持打印的 PDF 查看器中打印。

能安装 Android APK 的鸿蒙机型可尝试 Android 版，仍需真机验收。无法安装 APK 的 HarmonyOS 7 / HarmonyOS NEXT 需要单独的 ArkWeb/ArkTS 容器；该原生壳尚未实现，本项目没有生成鸿蒙 HAP 安装包。

## 试卷、复练与统计口径

- 照片支持 JPEG、PNG、WebP，也可上传 PDF。每份文件上限 12 MiB，单次至多 12 份文件、合计 48 MiB。
- 「试卷批改 → 上传试卷」提交后进入自动批改。「错题本 → 拍照框选错题」用于收录老师已批改的卷子，上传后可逐页框选，已有老师卷也可在这里续录。框住题干、作答和老师批注后，截图先保存到错题本。使用 Codex 时，分析请求只发送框选区域。系统记录题型、有证据的错因及分类，证据不足时显示待确认。题干尚未识别的记录可重试分析，识别后可用于复练。
- 框选分析会结合墨色、笔迹和划改痕迹，分别记录原作答与订正笔记。蓝笔常用于订正，具体归属以图中证据判断。错因只依据能确认的原作答和老师批注。可打开已收录题目并点「重新分析」，用新版规则更新已有记录。
- 订正内容会单独核对，记录订正是否仍有问题。确认的题面问题保留说明，并从确定错题和复练选题中排除。
- 每道题可记录正确思路、自查方法和复练重点。复练出题和独立验题会检查这些具体目标，过程错误题要求写出步骤。
- 错题本可按科目、题型和错因筛选。分类统计按当前科目汇总已收录题目。
- 错题本每道题可单独「重新分析」。框选收录的题目使用原截图，自动批改和在线练习的错题使用已记录的题干、作答和评分依据。
- 「错题复练」根据已确认错题的题干和错因生成变式。自动选题每卷最多 6 题，优先安排到期和近期尚未练到的题目。自主勾选可按科目选择最多 40 条错题，每条生成一道变式。默认每周日上海时间 19:00 生成到期复练卷，重启后检查最近一个排期。
- 批改时会记录可定位错题的原卷区域，错题本从原卷显示截图。复核人可在错题卡片预览原页、补存截图或调整裁剪范围。
- 复核人可在「改判」选择忽略。已忽略的题保留原判定和分值。错题本与复练选题会跳过这类题，改回「错误」可恢复收录。
- 「独立短测」按各科固定考点、难度和分值生成新题。进退曲线只使用完整、已评分且声明独立完成的首次作答。学校卷得分另行显示，有未判分项的短测等复核完成后进入统计。学生可使用纸卷练习和上传复核，独立趋势使用网页短测记录。
- 两种练习都由当前模型出题并另行核验，通过后可导出 A4 学生卷。答案 PDF 单独授权，学生提交网页作答或纸卷完成批改后可查看。
- 复核人可删除练习卷和作业。删除练习卷会移除该卷的在线作答，并将关联的纸卷转为独立作业。删除作业会移除该作业的批改历史、附件和错题。学习统计随删除重新计算。

数据库和附件默认位于 `server/data/`。备份时先停止服务，再将整个目录复制到独立位置。恢复时在另一数据目录启动服务并打开已上传的试卷和复练卷，确认数据和附件可读。

## 验证

在 `server/` 执行 `npm run check` 和 `npm run test:integration`。集成测试使用临时数据库、模拟模型和本机 Chromium，验证权限、上传去重、无分值批改、自动错题收录、改判、按题流式回复、PDF 和短测统计。真实模型的手写识别效果需用脱敏试卷单独验收。

手机接入与共享客户端的专项验证：

```powershell
# 在 apps/hu-study-coach/server/ 执行
node --disable-warning=ExperimentalWarning --test test/mobile-security.test.ts test/mobile-client.test.mjs
node --test ../client/test/api.test.js

# 在 apps/hu-study-coach/mobile/ 执行
npm run check
node --test test/shell.test.mjs
```

手机构建只生成本地壳与 `native-runtime.js`，不会打包 `client/` 业务页面。这些验证不调用真实模型；局域网 HTTPS、原生权限、相机、PDF 查看器及打印能力仍需在实际部署与 Android/iOS 真机上验收。
