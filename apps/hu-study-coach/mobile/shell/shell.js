// Connects the offline launcher to a validated computer origin without sending login credentials.
const form = document.querySelector("#connection-form");
const address = document.querySelector("#server-address");
const feedback = document.querySelector("#feedback");
const retry = document.querySelector("#retry");
const controls = [...form.querySelectorAll("input, button")];
const shell = window.HuStudyNative?.shell;
let savedOrigin = "";
let connection;
let edited = false;

function validateOrigin(value) {
	let url;
	try { url = new URL(value.trim()); } catch { throw new Error("请填写完整的 HTTPS 服务地址。"); }
	if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
		throw new Error("请仅填写 HTTPS 服务地址，不要包含页面路径、账号或参数。");
	}
	if (url.hostname === "localhost" || url.hostname.endsWith(".localhost") || url.hostname === "[::1]" || url.hostname.startsWith("127.")) {
		throw new Error("这个地址指向手机自身，请填写电脑的局域网 HTTPS 地址。");
	}
	return url.origin;
}

async function connect(value) {
	if (controls.some((control) => control.disabled)) return;
	for (const control of controls) control.disabled = true;
	feedback.textContent = "正在连接电脑服务…";
	const attempt = new AbortController();
	connection = attempt;
	try {
		const origin = validateOrigin(value);
		const response = await fetch(`${origin}/api/session`, {
			headers: { "X-Hu-Study-Client": "mobile" },
			credentials: "omit", mode: "cors", redirect: "error",
			signal: AbortSignal.any([attempt.signal, AbortSignal.timeout(12_000)]),
		});
		if (!response.ok) throw new Error("服务未接受连接，请检查电脑上的 HTTPS 地址和 TUTOR_PUBLIC_ORIGIN 配置。");
		const session = await response.json();
		// The candidate server is a wire boundary; only the unauthenticated session protocol is accepted.
		if (session.role !== null || typeof session.modelAvailable !== "boolean") throw new Error("该地址没有返回沪学伴连接协议，请检查地址和服务版本。");
		attempt.signal.throwIfAborted();
		await shell.connect({ origin });
	} catch (error) {
		if (attempt.signal.aborted) return;
		feedback.textContent = error instanceof TypeError || error.name === "TimeoutError"
			? "无法连接电脑。请确认同一局域网、服务已启动，并在手机浏览器中验证 HTTPS 证书。"
			: error.message || "连接失败，请重试。";
	} finally {
		if (connection === attempt) connection = undefined;
		for (const control of controls) control.disabled = false;
	}
}

address.addEventListener("input", () => { edited = true; });
form.addEventListener("submit", (event) => { event.preventDefault(); void connect(address.value); });
retry.addEventListener("click", () => { void connect(savedOrigin); });
window.addEventListener("pagehide", () => { connection?.abort(); });

if (!shell) {
	feedback.textContent = "原生连接组件不可用，请更新沪学伴安装包后重试。";
	for (const control of controls) control.disabled = true;
} else {
	void shell.getConfiguration().then((configuration) => {
		if (configuration.serverOrigin) {
			savedOrigin = validateOrigin(configuration.serverOrigin);
			if (!edited) address.value = savedOrigin;
			retry.hidden = false;
		}
		if (!connection && !edited) feedback.textContent = configuration.errorMessage || "";
	}).catch(() => {
		if (!connection && !edited) feedback.textContent = "读取已保存的服务地址失败，请重新填写。";
	});
}
