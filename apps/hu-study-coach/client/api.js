import { getNativePlatform } from "./platform.js";

let sessionToken = null;
let connectionVersion = 0;
let connectionController = new AbortController();

export function isNativeClient() {
	return getNativePlatform() !== null;
}

export function serverAddress() {
	return location.origin;
}

export function clearClientSession() {
	sessionToken = null;
	connectionVersion++;
	connectionController.abort();
	connectionController = new AbortController();
}

export function resourceUrl(path) {
	// API paths from stored records and attributes are a trust boundary: never send credentials to an external URL.
	if (!path.startsWith("/") || path.startsWith("//") || path.includes("\\")) throw new Error("资源地址格式有误。");
	const url = new URL(`/api${path}`, "https://hu-study.invalid");
	if (!url.pathname.startsWith("/api/") || url.hash) throw new Error("资源地址格式有误。");
	if (!isNativeClient()) return `${url.pathname}${url.search}`;
	return `${serverAddress()}${url.pathname}${url.search}`;
}

function mobileHeaders(headers) {
	const result = new Headers(headers);
	result.set("X-Hu-Study-Client", "mobile");
	if (sessionToken) result.set("Authorization", `Bearer ${sessionToken}`);
	else result.delete("Authorization");
	return result;
}

function requireCurrentConnection(version, signal) {
	signal?.throwIfAborted();
	if (version !== connectionVersion) throw new DOMException("连接已切换", "AbortError");
}

export async function request(path, options = {}) {
	const currentVersion = connectionVersion;
	const native = isNativeClient();
	const url = resourceUrl(path);
	const signal = native ? AbortSignal.any([connectionController.signal, ...(options.signal ? [options.signal] : [])]) : options.signal;
	let response;
	try {
		response = await fetch(url, native ? {
			...options, headers: mobileHeaders(options.headers), signal, credentials: "omit", mode: "same-origin", redirect: "error",
		} : options);
	} catch (error) {
		if (signal?.aborted || error.name === "AbortError") throw error;
		throw new Error(native
			? "无法连接电脑服务，请检查同一局域网、服务地址和 HTTPS 证书是否受信任。"
			: "连接中断，请确认能访问局域网服务后重试。", { cause: error });
	}
	if (native) requireCurrentConnection(currentVersion, signal);
	if (!response.ok) {
		const error = await response.json().catch(() => null);
		if (native) requireCurrentConnection(currentVersion, signal);
		const failure = new Error(error?.message ?? `请求失败（${response.status}）`);
		failure.status = response.status;
		failure.code = error?.code;
		if (response.status === 401 && path !== "/login") {
			if (native) clearClientSession();
			window.dispatchEvent(new Event("study-session-expired"));
		}
		throw failure;
	}
	return response;
}

export async function read(path, options) {
	const currentVersion = connectionVersion;
	const response = await request(path, options);
	const data = response.status === 204 ? null : await response.json();
	if (isNativeClient()) requireCurrentConnection(currentVersion);
	if (isNativeClient() && path === "/login") {
		// Login responses cross the wire; older servers cannot issue an App session.
		if (typeof data?.sessionToken !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(data.sessionToken)) {
			throw new Error("服务端尚未提供手机 App 登录，请更新并重启电脑上的沪学伴服务。");
		}
		clearClientSession();
		sessionToken = data.sessionToken;
		delete data.sessionToken;
	}
	if (isNativeClient() && path === "/logout") clearClientSession();
	return data;
}

export function send(path, method, data) {
	return read(path, {
		method,
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(data),
	});
}

export async function* events(response) {
	const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
	let buffer = "";
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) return;
			buffer += value;
			for (let separator = /\r?\n\r?\n/.exec(buffer); separator; separator = /\r?\n\r?\n/.exec(buffer)) {
				const fields = buffer.slice(0, separator.index).split(/\r?\n/);
				buffer = buffer.slice(separator.index + separator[0].length);
				const name = fields.find((line) => line.startsWith("event:"))?.slice(6).trim();
				const data = fields.filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trimStart());
				if (data.length) yield { name, data: JSON.parse(data.join("\n")) };
			}
		}
	} finally {
		await reader.cancel().catch(() => {});
		reader.releaseLock();
	}
}

export async function loadImage(image, path, { signal } = {}) {
	if (!isNativeClient()) {
		image.src = resourceUrl(path);
		return () => {};
	}
	const currentVersion = connectionVersion;
	const lifetime = AbortSignal.any([connectionController.signal, ...(signal ? [signal] : [])]);
	const response = await request(path, { signal: lifetime });
	const blob = await response.blob();
	requireCurrentConnection(currentVersion, lifetime);
	const url = URL.createObjectURL(blob);
	image.src = url;
	let released = false;
	const release = () => {
		if (released) return;
		released = true;
		lifetime.removeEventListener("abort", release);
		if (image.getAttribute("src") === url) image.removeAttribute("src");
		URL.revokeObjectURL(url);
	};
	// Cleanup can run between this function's completion and its caller receiving the disposer.
	lifetime.addEventListener("abort", release, { once: true });
	return release;
}

export async function openDocument(path, { fileName = "沪学伴.pdf", action = "preview" } = {}) {
	const url = resourceUrl(path);
	const native = getNativePlatform();
	if (native) {
		if (!sessionToken) throw new Error("请先登录后打开文件。");
		const currentVersion = connectionVersion;
		const signal = connectionController.signal;
		try {
			await native.openPdf({ url, headers: Object.fromEntries(mobileHeaders()), fileName, signal }, action);
			requireCurrentConnection(currentVersion, signal);
		} catch (error) {
			requireCurrentConnection(currentVersion, signal);
			if (error.status === 401) {
				clearClientSession();
				window.dispatchEvent(new Event("study-session-expired"));
			}
			throw error;
		}
	} else {
		const opened = window.open(url, "_blank", "noopener,noreferrer");
		// noopener deliberately makes window.open return null even when the tab opens.
		if (opened) opened.opener = null;
	}
}

export function watchExam(id, onStatus, onError) {
	const controller = new AbortController();
	let timer;
	async function connect() {
		try {
			const response = await request(`/exams/${encodeURIComponent(id)}/events`, { signal: controller.signal });
			for await (const event of events(response)) {
				if (controller.signal.aborted) return;
				if (event.name !== "status") continue;
				onStatus(event.data);
				if (event.data.status !== "queued" && event.data.status !== "processing") return;
			}
		} catch (error) {
			if (controller.signal.aborted || error.name === "AbortError" || error.status === 401) return;
			onError?.(error);
		}
		if (!controller.signal.aborted) timer = window.setTimeout(connect, 3_000);
	}
	void connect();
	return () => { controller.abort(); window.clearTimeout(timer); };
}

export function submissionKey() {
	// getRandomValues also works during same-machine HTTP development.
	const bytes = crypto.getRandomValues(new Uint8Array(16));
	bytes[6] = (bytes[6] & 15) | 64;
	bytes[8] = (bytes[8] & 63) | 128;
	const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
