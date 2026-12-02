# 沪学伴手机 App

使用 Capacitor 8 实现 Android/iOS 原生壳。安装包只包含 `shell/` 连接/错误页和 `native-runtime.js`，业务 HTML、CSS、JavaScript 从用户配置的电脑 HTTPS 地址加载。`server/` 在电脑上提供同一套 `../client/` 页面，执行批改、分析和 PDF 生成。

目录职责：

| 目录或文件 | 职责 |
| --- | --- |
| `shell/` | 无网也能显示的本地服务连接/错误页，校验地址并匿名探测服务 |
| `src/main.js` | 原生运行时的构建入口，不导入共享业务页面 |
| `src/native-runtime.js` | 相机、相册、文件下载、原生预览、分享和生命周期 |
| `vite.config.js` | 构建独立 `native-runtime.js` 并复制 `shell/` 至 `dist/`；检查构建不包含 `client/` |
| `capacitor.config.json` | App 标识、名称和原生容器配置 |
| `android/` | Android Studio 工程 |
| `ios/` | Xcode 工程，使用 Swift Package Manager |
| `scripts/check.mjs` | 检查 JavaScript 语法、正式包网络配置及构建后 CSP |
| `assets/icon.svg`、`scripts/generate-icons.mjs` | 共用图标源文件及可重现的 Android/iOS 图标生成 |

App ID 为 `cn.huxueban.coach`，显示名称为「沪学伴」。当前应用版本 `0.2.0`，Android `versionCode` 和 iOS `CURRENT_PROJECT_VERSION` 均为 `2`。后续分发新版本时递增构建号，并保持两端版本和 `package.json` 一致。

修改 `assets/icon.svg` 后执行 `npm run icons` 重新生成图标。图标使用几何路径，不依赖系统字体；生成的原生图标应随源文件一起提交。

## 连接电脑服务

1. 按 [主项目说明](../README.md#局域网访问) 启动电脑上的 server 和 Caddy，设置 `TUTOR_PUBLIC_ORIGIN=https://tutor.home.arpa`。该域名需在手机所在 Wi-Fi 上解析到电脑的固定局域网 IP。
2. 在手机上安装并信任你自己的 Caddy 根 CA **证书**。保管好 CA 私钥，私钥不放进 App、安装包或手机。Android 通常在系统设置的「安全 → 加密与凭据 → 安装 CA 证书」中安装；iOS 安装描述文件后，还需在「通用 → 关于本机 → 证书信任设置」中开启完全信任。
3. 先用手机浏览器访问完整的 HTTPS 地址，确认页面能正常打开且没有证书错误。
4. App 首次打开时填写同一个 HTTPS 服务地址。壳匿名探测连接成功后在本地保存地址，加载电脑上的页面，再使用现有学生或复核人口令登录。手机上的 `127.0.0.1` 指手机自身，不能用它连接电脑服务。

本地连接页的来源为 Android `https://localhost`、iOS `capacitor://localhost`。服务端只向这两个精确来源开放无 Cookie、无 Authorization 的 `GET /api/session` 探测及对应预检；本地页面不能登录或读取学习数据。加载的远程页面与 API 同源，业务请求携带 `X-Hu-Study-Client: mobile`，登录返回 Bearer 会话。凭据仅保存在页面内存，不回退使用浏览器 Cookie；页面刷新、过期或系统结束页面后重新登录。OpenAI Codex 授权凭据保留在电脑上，首次建议在电脑网页完成 Codex 授权。

原生层在每次受信任页面的文档开始时注入 Capacitor 与沪学伴运行时，先于页面业务脚本执行。原生导航仅放行配置地址的精确协议、主机和端口；TLS 验证失败或主页加载失败返回本地连接页，可检查地址或重试。业务页的「服务连接」返回本地设置，「刷新页面」重新加载电脑上的最新版；操作前会提示未提交内容可能丢失。

Android 工程允许使用系统或用户已安装的 CA 验证 HTTPS，以支持家庭局域网证书；明文 HTTP 关闭。iOS 保留系统 TLS 验证。不要配置 `server.url`、`cleartext` 或忽略证书错误来绕过连接问题。

电脑与手机需能相互访问。App 本身不提供公网穿透，也不会在手机上运行批改模型。已提交到服务端的批改任务在 App 切后台后继续执行，返回前台时重新同步状态。

## Windows 打包 Android

依赖：Node.js 22.19 或更新版本、支持 Android API 36 的 Android Studio、Android SDK Platform 36、完整 JDK 21（包含 `javac`、`jar` 和 `jlink`）。仅供 IDE 运行的裁剪版 Java 可能缺少 `jlink`，无法完成 Android 编译。新版 Android Studio 自带的 Java 可能高于 21，工程的 Gradle JDK 应单独选择完整 JDK 21。

Android 原生安装最低为 Android 7.0（API 24），共享页面要求 Chromium WebView 119 或更新版本；容器已设置 `minWebViewVersion=119`。Android 7 的 Chrome/WebView 最后版本为 119，只有厂商提供该 WebView 升级并实际选为系统 WebView 时才可能满足要求。手机系统版本足够并不代表 WebView 足够新，建议使用更新的 Android 和系统 WebView。华为等厂商的 WebView 版本编号与 Chromium 不同，仍需实际 API 能力检查和真机验收。

在 PowerShell 执行：

```powershell
Set-Location C:\dev\pi-main\pi-main\apps\hu-study-coach\mobile
npm ci --ignore-scripts
npm run check
npm run sync:android
npm run open:android
```

Android Studio 打开 `mobile/android/` 后等待 Gradle 同步。首次同步需要下载 Gradle、Android 和原生插件依赖。此项目不依赖 Google 登录、Firebase 或 Google Play 服务；没有系统 Photo Picker 时，相册选择使用系统文件选择器回退。

调试安装包可在 Android Studio 的「Build → Generate App Bundles or APKs → Generate APKs」生成。也可在已配置 SDK 和 JDK 的终端执行：

```powershell
Set-Location C:\dev\pi-main\pi-main\apps\hu-study-coach\mobile\android
.\gradlew.bat assembleDebug
```

命令行构建还需把当前终端的 `JAVA_HOME` 指向完整 JDK 21；Android Studio 的 Gradle JDK 设置不会自动改变外部 PowerShell 的 Java。项目 SDK 地址由本机 `android/local.properties` 的 `sdk.dir` 配置，IDE 的 `GRADLE_LOCAL_JAVA_HOME` 可通过 `android/.gradle/config.properties` 的 `java.home` 指定。这些本机路径不提交到 Git。

默认输出路径为 `android/app/build/outputs/apk/debug/app-debug.apk`。安装到手机并允许该安装来源后，即可配置服务地址。

正式分发时使用「Generate Signed App Bundle or APK」生成签名 APK。签名密钥自行创建并保存在仓库外，后续更新必须使用同一签名。无需为本项目添加 `google-services.json`。

从旧版内置页面架构升级时，需要重新生成并安装一次 `0.2.0` APK。之后仅修改电脑 `client/` 时，App 点「刷新页面」即可更新 HTML、JavaScript 和 CSS，无需同步或重新打包；服务端对静态资源发送 `Cache-Control: no-store`，页面刷新后需重新登录。修改原生能力、权限、`shell/` 或 `mobile/src/` 时，重新执行 `npm run sync:android` 并生成 APK。`dist/` 和复制到原生工程的资源是生成文件，不提交到 Git。

## Mac 打包 iOS

仓库已包含 iOS 工程。将整个仓库复制或拉取到 Mac，保留 `client/` 与 `mobile/` 的相对位置。安装 Node.js 22.19 或更新版本、兼容 Capacitor 8 的 Xcode（官方当前要求 Xcode 26 或更新版本），完成 Xcode 首次启动和命令行工具设置。

在 Mac 终端进入 `apps/hu-study-coach/mobile/`：

```sh
npm ci --ignore-scripts
npm run check
npm run prepare:ios
npm run open:ios
```

在 Xcode 的 App target → Signing & Capabilities 中选择你的 Team，检查 Bundle Identifier，然后选择连接的 iPhone 运行。归档、TestFlight 或其他分发方式按你的 Apple 账号和签名能力选择。iOS 工程最低系统版本为 **iOS 17.4**，与共享页面使用的 `AbortSignal.any()` 等 WebKit API 保持一致，使用 SPM 管理原生插件，无需安装 CocoaPods。

`npm run sync:ios` 和 `npm run prepare:ios` 会在 Capacitor 同步后，将 SPM 的最低 iOS 版本保持为 `17.4`。请使用这两个脚本；直接运行 `cap sync ios` 只保留主版本，需要再运行项目脚本恢复精确基线。

工程已包含相机、相册和局域网访问用途说明，以及 Filesystem 所需的文件时间戳隐私声明。首次访问局域网时允许系统权限；自签 CA 仍需按前面的步骤安装并信任。电脑 `client/` 更新后在 App 刷新即可；原生能力、权限或本地壳变更才需要执行 `npm run sync:ios` 并重新编译签名。

## 拍照与 PDF

- 拍照保留原分辨率，JPEG 质量 95，纠正方向；相册读取原图文件，不将缩略图用于批改。上传沿用每份 12 MiB、总计 48 MiB、最多 12 份的限制。
- PDF 和原卷文件使用当前登录会话下载到 App 缓存，再调用原生文件预览或系统分享。Android 需要安装能打开 PDF 的查看器。
- 通过「分享」可保存至系统文件或发送到其他应用；打印可在支持打印的 PDF 查看器或系统分享扩展中完成，具体由手机安装的应用和打印服务决定。
- 每次下载前清理超过 24 小时的临时文件，并将下载缓存控制在最近约 20 个文件；可在系统应用设置中清除缓存。通过分享另存的副本由用户管理。
- App 切后台期间不能保证上传连接持续存活；上传成功进入服务端队列后，关闭 App 不影响该批改任务。系统彻底结束 App 后需重新登录，未提交的表单和照片选择可能需要重新填写。

## 鸿蒙手机

能安装并运行 Android APK 的鸿蒙机型，可以尝试本项目 Android 包；拍照、文件选择和 PDF 预览仍需真机确认。不能安装 APK 的 HarmonyOS 7 / HarmonyOS NEXT 需要另做 ArkWeb/ArkTS 原生壳并适配原生桥接，可以复用电脑上的网页和服务端。该原生鸿蒙壳尚未实现，没有生成 HAP 包。

## 验证范围

本地可执行 `npm run check`、`npm run build` 和 `npm run sync:android`，检查本地壳/桥接构建及原生插件同步，构建不包含业务网页。服务端手机专项测试验证来源、Bearer/Cookie 隔离、SSE、PDF 权限及静态资源不缓存；浏览器集成测试使用模拟原生接口验证远程网页行为，不能代替真机验证。局域网 HTTPS 需按前述步骤实际配置；Android 安装、拍照权限、用户 CA、后台恢复、PDF 预览和分享需真机验收，iOS 编译和签名需在 Mac 验证。

在 `mobile/` 运行 `node --test test/shell.test.mjs`，验证连接页的地址校验、匿名探测、失败重试和离页取消。在 `mobile/android/` 配好 JDK 21 后运行 `.\gradlew.bat :app:testDebugUnitTest --tests cn.huxueban.coach.ServerOriginTest`，验证原生地址与端口隔离。iOS 的编译、证书和原生桥接验证需要 Mac/Xcode。

官方参考：[Capacitor 环境要求](https://capacitorjs.com/docs/getting-started/environment-setup)、[Camera](https://capacitorjs.com/docs/apis/camera)、[File Transfer](https://capacitorjs.com/docs/apis/file-transfer)、[File Viewer](https://capacitorjs.com/docs/apis/file-viewer)、[Share](https://capacitorjs.com/docs/apis/share)、[iOS 隐私声明](https://capacitorjs.com/docs/ios/privacy-manifest)、[WebKit 17.4 API](https://webkit.org/blog/15063/webkit-features-in-safari-17-4/)、[Chromium Android 7 支持边界](https://groups.google.com/a/chromium.org/g/chromium-dev/c/B9AYI3WAvRo/m/lBeWzrBFBQAJ)。
