import { strict as assert } from "node:assert";
import { afterEach, beforeEach, test } from "node:test";
import {
	clearClientSession, events, loadImage, openDocument, read, resourceUrl, send,
	serverAddress, watchExam,
} from "../api.js";

const token = "a".repeat(43);
const globals = new Map();

beforeEach(() => {
	for (const key of ["window", "localStorage", "location"]) globals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
	globalThis.window = Object.assign(new EventTarget(), { setTimeout, clearTimeout, HuStudyNative: { version: 1 } });
	const storage = new Map();
	globalThis.localStorage = {
		getItem: (key) => storage.get(key) ?? null,
		setItem: (key, value) => storage.set(key, value),
	};
	globalThis.location = { origin: "https://tutor.home.arpa" };
});

afterEach(() => {
	clearClientSession();
	for (const [key, descriptor] of globals) {
		if (descriptor) Object.defineProperty(globalThis, key, descriptor);
		else Reflect.deleteProperty(globalThis, key);
	}
});

test("native requests use the currently loaded server and resource paths cannot leave that server", () => {
	assert.equal(serverAddress(), "https://tutor.home.arpa");
	assert.equal(resourceUrl("/exams/a?revision=2"), "https://tutor.home.arpa/api/exams/a?revision=2");
	for (const path of ["https://evil.example", "//evil.example", "/../login", "/%2e%2e/login", "/exams#fragment", "/\\evil.example"]) {
		assert.throws(() => resourceUrl(path));
	}
});

test("native login keeps its token only in memory and logout removes it", async (context) => {
	const calls = [];
	context.mock.method(globalThis, "fetch", async (url, options) => {
		calls.push({ url, options });
		if (url.endsWith("/login")) return Response.json({ role: "reviewer", sessionToken: token });
		if (url.endsWith("/logout")) return new Response(null, { status: 204 });
		return Response.json({ role: "reviewer" });
	});
	assert.deepEqual(await send("/login", "POST", { role: "reviewer", passcode: "test-only-passcode" }), { role: "reviewer" });
	await read("/session");
	assert.equal(calls[0].options.headers.has("Authorization"), false);
	assert.equal(calls[1].options.headers.get("Authorization"), `Bearer ${token}`);
	assert.equal(calls[1].options.headers.get("X-Hu-Study-Client"), "mobile");
	assert.equal(calls[1].options.credentials, "omit");
	assert.equal(calls[1].options.mode, "same-origin");
	assert.equal(calls[1].options.redirect, "error");
	assert.equal(localStorage.getItem("hu-study-server-origin"), null);
	assert.equal(localStorage.getItem("sessionToken"), null);
	await read("/logout", { method: "POST" });
	await read("/session");
	assert.equal(calls.at(-1).options.headers.has("Authorization"), false);
});

test("leaving the page aborts requests and discards even a late login response", async (context) => {
	let resolve;
	let signal;
	context.mock.method(globalThis, "fetch", (_url, options) => {
		signal = options.signal;
		return new Promise((done) => { resolve = done; });
	});
	const login = send("/login", "POST", { role: "student", passcode: "test-only-passcode" });
	clearClientSession();
	location.origin = "https://second.home.arpa";
	assert.equal(signal.aborted, true);
	resolve(Response.json({ role: "student", sessionToken: token }));
	await assert.rejects(login, { name: "AbortError" });
	const fetch = context.mock.method(globalThis, "fetch", async () => Response.json({ role: null }));
	await read("/session");
	const [url, options] = fetch.mock.calls[0].arguments;
	assert.equal(url, "https://second.home.arpa/api/session");
	assert.equal(options.headers.has("Authorization"), false);
});

test("malformed login responses cannot establish a session and 401 clears a prior session", async (context) => {
	let response = Response.json({ role: "student" });
	context.mock.method(globalThis, "fetch", async () => response);
	await assert.rejects(send("/login", "POST", {}), /服务端尚未提供手机 App 登录/);
	response = Response.json({ role: "student", sessionToken: token });
	await send("/login", "POST", {});
	let expired = 0;
	window.addEventListener("study-session-expired", () => expired++);
	response = Response.json({ message: "请先登录。" }, { status: 401 });
	await assert.rejects(read("/dashboard"), { status: 401 });
	assert.equal(expired, 1);
	const fetch = context.mock.method(globalThis, "fetch", async () => Response.json({ role: null }));
	await read("/session");
	assert.equal(fetch.mock.calls[0].arguments[1].headers.has("Authorization"), false);
});

test("browser requests retain same-origin URLs and do not receive native headers", async (context) => {
	window.HuStudyNative = undefined;
	const fetch = context.mock.method(globalThis, "fetch", async () => Response.json({ role: "student" }));
	assert.equal(resourceUrl("/session"), "/api/session");
	assert.equal(serverAddress(), "https://tutor.home.arpa");
	await read("/session");
	assert.deepEqual(fetch.mock.calls[0].arguments, ["/api/session", {}]);
});

test("a late 401 body from a previous connection cannot invalidate the new login", async (context) => {
	let finishBody;
	let notifyBodyStarted;
	const bodyStarted = new Promise((resolve) => { notifyBodyStarted = resolve; });
	let currentToken = token;
	const denied = Response.json({ message: "expired" }, { status: 401 });
	context.mock.method(denied, "json", () => {
		notifyBodyStarted();
		return new Promise((resolve) => { finishBody = resolve; });
	});
	context.mock.method(globalThis, "fetch", async (url) => url.endsWith("/login")
		? Response.json({ role: "student", sessionToken: currentToken }) : denied);
	await send("/login", "POST", {});
	const pending = read("/dashboard");
	await bodyStarted;
	clearClientSession();
	location.origin = "https://second.home.arpa";
	currentToken = "b".repeat(43);
	await send("/login", "POST", {});
	let expired = false;
	window.addEventListener("study-session-expired", () => { expired = true; });
	finishBody({ message: "expired" });
	await assert.rejects(pending, { name: "AbortError" });
	const fetch = context.mock.method(globalThis, "fetch", async () => Response.json({ role: "student" }));
	await read("/session");
	assert.equal(fetch.mock.calls[0].arguments[1].headers.get("Authorization"), `Bearer ${currentToken}`);
	assert.equal(expired, false);
});

test("protected native images use bearer fetch and release their blob URL", async (context) => {
	context.mock.method(globalThis, "fetch", async (url) => url.endsWith("/login")
		? Response.json({ role: "student", sessionToken: token }) : new Response(new Uint8Array([1, 2, 3]), { headers: { "Content-Type": "image/png" } }));
	await send("/login", "POST", {});
	const image = { src: "", getAttribute() { return this.src; }, removeAttribute() { this.src = ""; } };
	const revoke = context.mock.method(URL, "revokeObjectURL", () => {});
	const release = await loadImage(image, "/exams/a/pages/1");
	assert.match(image.src, /^blob:/);
	const url = image.src;
	release();
	assert.equal(image.src, "");
	assert.equal(revoke.mock.calls[0].arguments[0], url);
});

test("native PDF operations pass authentication in headers and keep it out of the URL", async (context) => {
	const calls = [];
	window.HuStudyNative.openPdf = async (...args) => calls.push(args);
	context.mock.method(globalThis, "fetch", async () => Response.json({ role: "student", sessionToken: token }));
	await assert.rejects(openDocument("/worksheets/a/pdf"), /请先登录/);
	await send("/login", "POST", {});
	await openDocument("/worksheets/a/pdf", { fileName: "数学练习卷.pdf", action: "share" });
	assert.equal(calls[0][0].url, "https://tutor.home.arpa/api/worksheets/a/pdf");
	assert.equal(calls[0][0].headers.authorization, `Bearer ${token}`);
	assert.equal(calls[0][0].headers["x-hu-study-client"], "mobile");
	assert.equal(calls[0][0].fileName, "数学练习卷.pdf");
	assert.equal(calls[0][1], "share");
});

test("image cleanup can run before the caller receives its disposer without leaking a blob", async (context) => {
	const controller = new AbortController();
	context.mock.method(globalThis, "fetch", async () => new Response(new Uint8Array([1, 2, 3])));
	const createObjectURL = URL.createObjectURL.bind(URL);
	context.mock.method(URL, "createObjectURL", (blob) => {
		queueMicrotask(() => controller.abort());
		return createObjectURL(blob);
	});
	const revoke = context.mock.method(URL, "revokeObjectURL", () => {});
	const image = { src: "", getAttribute() { return this.src; }, removeAttribute() { this.src = ""; } };
	const release = await loadImage(image, "/exams/a/pages/1", { signal: controller.signal });
	assert.equal(image.src, "");
	assert.equal(revoke.mock.calls.length, 1);
	release();
	assert.equal(revoke.mock.calls.length, 1);
});

test("a PDF failure from a previous computer cannot expire the new computer's login", async (context) => {
	let failDownload;
	let downloadSignal;
	window.HuStudyNative.openPdf = (file) => {
		downloadSignal = file.signal;
		return new Promise((_resolve, reject) => { failDownload = reject; });
	};
	context.mock.method(globalThis, "fetch", async () => Response.json({ role: "student", sessionToken: token }));
	await send("/login", "POST", {});
	const pending = openDocument("/worksheets/a/pdf");
	clearClientSession();
	location.origin = "https://second.home.arpa";
	await send("/login", "POST", {});
	let expired = false;
	window.addEventListener("study-session-expired", () => { expired = true; });
	failDownload(Object.assign(new Error("expired"), { status: 401 }));
	await assert.rejects(pending, { name: "AbortError" });
	assert.equal(downloadSignal.aborted, true);
	assert.equal(expired, false);
});

test("SSE parsing handles split UTF-8 records and cancels the reader on early exit", async () => {
	let cancelled = false;
	const encoder = new TextEncoder();
	const bytes = encoder.encode('event: status\r\ndata: {"title":"数学卷","status":"published"}\r\n\r\n');
	const response = new Response(new ReadableStream({
		start(controller) { for (const byte of bytes) controller.enqueue(new Uint8Array([byte])); },
		cancel() { cancelled = true; },
	}));
	for await (const event of events(response)) {
		assert.equal(event.name, "status");
		assert.equal(event.data.title, "数学卷");
		break;
	}
	assert.equal(cancelled, true);
});

test("exam progress uses authenticated fetch and stops after the final status", async (context) => {
	let complete;
	let count = 0;
	context.mock.method(globalThis, "fetch", async (url, options) => {
		if (url.endsWith("/login")) return Response.json({ role: "student", sessionToken: token });
		count++;
		assert.equal(options.headers.get("Authorization"), `Bearer ${token}`);
		return new Response('event: status\ndata: {"status":"published"}\n\n');
	});
	await send("/login", "POST", {});
	const done = new Promise((resolve) => { complete = resolve; });
	const stop = watchExam("exam-id", complete);
	assert.equal((await done).status, "published");
	stop();
	assert.equal(count, 1);
});
