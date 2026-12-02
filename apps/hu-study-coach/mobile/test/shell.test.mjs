// Exercises the offline launcher's server boundary without using a model or saved student data.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { createContext, runInContext } from "node:vm";

const source = await readFile(new URL("../shell/shell.js", import.meta.url), "utf8");

async function launcher(options = {}) {
	const listeners = new Map();
	const input = { value: "", disabled: false, addEventListener: (name, callback) => listeners.set(`input:${name}`, callback) };
	const retry = { hidden: true, disabled: false, addEventListener: (name, callback) => listeners.set(`retry:${name}`, callback) };
	const submit = { disabled: false };
	const feedback = { textContent: "" };
	const form = {
		querySelectorAll: () => [input, retry, submit],
		addEventListener: (name, callback) => listeners.set(`form:${name}`, callback),
	};
	const elements = { "#connection-form": form, "#server-address": input, "#feedback": feedback, "#retry": retry };
	const requests = [];
	const connections = [];
	const native = options.unavailable ? undefined : { shell: {
		getConfiguration: () => options.configuration ?? Promise.resolve({ serverOrigin: "", mode: "launcher", bridgeVersion: 1 }),
		connect: async (value) => { connections.push(value); },
	} };
	const context = createContext({
		document: { querySelector: (selector) => elements[selector] },
		window: { HuStudyNative: native, addEventListener: (name, callback) => listeners.set(`window:${name}`, callback) },
		URL, AbortController, AbortSignal,
		fetch: async (url, init) => {
			requests.push({ url, init });
			return options.fetch ? options.fetch(url, init) : { ok: true, json: async () => ({ role: null, modelAvailable: true }) };
		},
	});
	runInContext(source, context);
	await setImmediate();
	return {
		input, retry, submit, feedback, requests, connections,
		async submitAddress(value) {
			input.value = value;
			listeners.get("input:input")();
			listeners.get("form:submit")({ preventDefault() {} });
			await setImmediate();
		},
		async retrySaved() { listeners.get("retry:click")(); await setImmediate(); },
		hide() { listeners.get("window:pagehide")(); },
	};
}

test("validates HTTPS origins before any network or native connection", async () => {
	for (const origin of ["http://computer.local", "https://localhost", "https://child.localhost", "https://127.1", "https://[::1]", "https://user:secret@computer.local", "https://computer.local/app", "https://computer.local?token=old", "https://computer.local/#page", "computer.local"]) {
		const page = await launcher();
		await page.submitAddress(origin);
		assert.equal(page.requests.length, 0, origin);
		assert.equal(page.connections.length, 0, origin);
		assert.ok(page.feedback.textContent, origin);
		assert.equal(page.submit.disabled, false);
	}
});

test("probes without credentials then passes only the normalized origin to the native shell", async () => {
	const page = await launcher();
	await page.submitAddress(" https://COMPUTER.local:443/ ");
	assert.equal(page.requests.length, 1);
	const { url, init } = page.requests[0];
	assert.equal(url, "https://computer.local/api/session");
	assert.equal(init.credentials, "omit");
	assert.equal(init.mode, "cors");
	assert.equal(init.redirect, "error");
	assert.deepEqual(Object.keys(init.headers), ["X-Hu-Study-Client"]);
	assert.equal(init.headers["X-Hu-Study-Client"], "mobile");
	assert.equal(page.connections.length, 1);
	assert.equal(page.connections[0].origin, "https://computer.local");
});

test("failed or unexpected session responses never persist an address", async () => {
	for (const response of [{ ok: false }, { ok: true, json: async () => ({ role: "reviewer", modelAvailable: true }) }, { ok: true, json: async () => ({ role: null }) }]) {
		const page = await launcher({ fetch: async () => response });
		await page.submitAddress("https://computer.local:8443");
		assert.equal(page.connections.length, 0);
		assert.ok(page.feedback.textContent);
		assert.equal(page.submit.disabled, false);
	}
});

test("saved address retries retain its port and display the native failure reason", async () => {
	const page = await launcher({ configuration: Promise.resolve({ serverOrigin: "https://computer.local:8443", errorMessage: "电脑证书验证失败。" }) });
	assert.equal(page.input.value, "https://computer.local:8443");
	assert.equal(page.retry.hidden, false);
	assert.equal(page.feedback.textContent, "电脑证书验证失败。");
	await page.retrySaved();
	assert.equal(page.connections[0].origin, "https://computer.local:8443");
});

test("page departure and duplicate submit cannot produce a stale native connection", async () => {
	let finish;
	const page = await launcher({ fetch: () => new Promise((resolve) => { finish = resolve; }) });
	await page.submitAddress("https://computer.local");
	await page.submitAddress("https://other.local");
	assert.equal(page.requests.length, 1);
	page.hide();
	assert.equal(page.requests[0].init.signal.aborted, true);
	finish({ ok: true, json: async () => ({ role: null, modelAvailable: true }) });
	await setImmediate();
	assert.equal(page.connections.length, 0);
});

test("a missing native bridge disables connection instead of navigating as a plain webpage", async () => {
	const page = await launcher({ unavailable: true });
	assert.equal(page.input.disabled, true);
	assert.equal(page.submit.disabled, true);
	assert.match(page.feedback.textContent, /安装包/);
});

test("late native configuration cannot overwrite a user-entered address or connection error", async () => {
	let finish;
	const page = await launcher({
		configuration: new Promise((resolve) => { finish = resolve; }),
		fetch: async () => ({ ok: false }),
	});
	await page.submitAddress("https://new-computer.local");
	const message = page.feedback.textContent;
	finish({ serverOrigin: "https://old-computer.local", errorMessage: "旧错误" });
	await setImmediate();
	assert.equal(page.input.value, "https://new-computer.local");
	assert.equal(page.feedback.textContent, message);
});
