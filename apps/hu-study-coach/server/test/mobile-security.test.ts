import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import type { Tutor } from "../src/ai.ts";
import { buildApp } from "../src/app.ts";
import { Store } from "../src/store.ts";

const publicOrigin = "https://tutor.home.arpa";
const host = "tutor.home.arpa";
const passcodes = { student: "test-student-123", reviewer: "test-reviewer-123" };
const mobileHeaders = { host, origin: publicOrigin, "x-hu-study-client": "mobile" };
const tutor: Tutor = {
	available: true, visionAvailable: true,
	async mark() { throw new Error("No model calls expected."); },
	async generatePractice() { throw new Error("No model calls expected."); },
	async talk(_input, onText) { onText("先核对题意。"); },
};

async function createApp(context: TestContext, origin: string | null = publicOrigin) {
	const directory = await mkdtemp(join(tmpdir(), "hu-mobile-security-"));
	const app = await buildApp({ logger: false, tutor, env: {
		TUTOR_DATA_DIR: directory, TUTOR_PUBLIC_ORIGIN: origin ?? undefined, TUTOR_WEEKLY_ENABLED: "0",
		TUTOR_CODEX_AUTH_FILE: join(directory, "auth.json"),
		TUTOR_REVIEWER_PASSCODE: passcodes.reviewer, TUTOR_STUDENT_PASSCODE: passcodes.student,
	} });
	context.after(async () => {
		await app.close();
		assert.equal(dirname(resolve(directory)), resolve(tmpdir()));
		assert.ok(basename(directory).startsWith("hu-mobile-security-"));
		await rm(directory, { recursive: true, force: true });
	});
	return { app, directory };
}

async function login(app: Awaited<ReturnType<typeof buildApp>>, role: "student" | "reviewer",
	headers: Record<string, string> = mobileHeaders) {
	const response = await app.inject({ method: "POST", url: "/api/login", headers,
		payload: { role, passcode: passcodes[role] } });
	assert.equal(response.statusCode, 200, response.body);
	return response;
}

test("remote HTML uses same-origin bearer sessions with the existing role permissions", async (context) => {
	const { app } = await createApp(context);
	const response = await login(app, "student");
	const { sessionToken, role } = response.json<{ sessionToken: string; role: string }>();
	assert.match(sessionToken, /^[A-Za-z0-9_-]{43}$/);
	assert.equal(role, "student");
	assert.equal(response.headers["set-cookie"], undefined);
	assert.equal(response.headers["access-control-allow-origin"], undefined);
	assert.equal(response.headers["access-control-allow-credentials"], undefined);
	const authenticated = { ...mobileHeaders, authorization: `Bearer ${sessionToken}` };
	assert.equal((await app.inject({ url: "/api/session", headers: authenticated })).json().role, "student");
	assert.equal((await app.inject({ url: "/api/dashboard", headers: authenticated })).statusCode, 200);
	for (const parameter of ["token", "sessionToken"]) {
		assert.equal((await app.inject({ url: `/api/dashboard?${parameter}=${sessionToken}`, headers: mobileHeaders })).statusCode, 401);
	}
	assert.equal((await app.inject({ url: "/api/model-settings", headers: authenticated })).statusCode, 403);
	const logout = await app.inject({ method: "POST", url: "/api/logout", headers: authenticated });
	assert.equal(logout.statusCode, 204);
	assert.equal(logout.headers["set-cookie"], undefined);
	assert.equal((await app.inject({ url: "/api/dashboard", headers: authenticated })).statusCode, 401);
	const reviewer = await login(app, "reviewer");
	assert.equal((await app.inject({ url: "/api/model-settings", headers: {
		...mobileHeaders, authorization: `Bearer ${reviewer.json().sessionToken}`,
	} })).statusCode, 200);
});

test("Origin-free mobile reads require browser-owned same-origin Fetch Metadata", async (context) => {
	const { app } = await createApp(context);
	const response = await login(app, "student");
	const headers = { host, "x-hu-study-client": "mobile", authorization: `Bearer ${response.json().sessionToken}`,
		"sec-fetch-site": "same-origin", "sec-fetch-mode": "same-origin" };
	for (const method of ["GET", "HEAD"] as const) {
		assert.equal((await app.inject({ method, url: "/api/dashboard", headers })).statusCode, 200);
	}
	for (const changes of [
		{ "sec-fetch-site": "" }, { "sec-fetch-site": "same-site" }, { "sec-fetch-site": "cross-site" },
		{ "sec-fetch-mode": "" }, { "sec-fetch-mode": "cors" }, { "sec-fetch-mode": "navigate" },
		{ origin: "https://evil.example" }, { origin: "null" }, { origin: `${publicOrigin}:444` },
	]) {
		assert.equal((await app.inject({ url: "/api/dashboard", headers: { ...headers, ...changes } })).statusCode, 403);
	}
	assert.equal((await app.inject({ method: "POST", url: "/api/logout", headers })).statusCode, 403);
	assert.equal((await app.inject({ url: "/api/dashboard", headers: {
		host, "x-hu-study-client": "mobile", authorization: headers.authorization,
	} })).statusCode, 403);
});

test("browser cookies stay HttpOnly and are ignored by mobile requests", async (context) => {
	const { app } = await createApp(context);
	const browser = { host, origin: publicOrigin };
	const browserLogin = await login(app, "reviewer", browser);
	assert.equal(browserLogin.json().sessionToken, undefined);
	assert.equal(browserLogin.headers["access-control-allow-origin"], undefined);
	assert.match(String(browserLogin.headers["set-cookie"]), /HttpOnly; SameSite=Strict; Secure/);
	const { name, value } = browserLogin.cookies[0];
	const cookie = `${name}=${value}`;
	assert.equal((await app.inject({ url: "/api/dashboard", headers: { host, cookie } })).statusCode, 200);
	const appCookie = { ...mobileHeaders, cookie };
	assert.equal((await app.inject({ url: "/api/session", headers: appCookie })).json().role, null);
	assert.equal((await app.inject({ url: "/api/dashboard", headers: appCookie })).statusCode, 401);
	for (const authorization of ["Bearer invalid", "Basic ignored", `Bearer ${"a".repeat(43)}`]) {
		assert.equal((await app.inject({ url: "/api/dashboard", headers: { ...appCookie, authorization } })).statusCode, 401);
	}
	const studentLogin = await login(app, "student");
	assert.equal((await app.inject({ url: "/api/session", headers: {
		...appCookie, authorization: `Bearer ${studentLogin.json().sessionToken}`,
	} })).json().role, "student");
	const logout = await app.inject({ method: "POST", url: "/api/logout", headers: { ...browser, cookie } });
	assert.equal(logout.statusCode, 204);
	assert.match(String(logout.headers["set-cookie"]), /Max-Age=0/);
	assert.equal((await app.inject({ url: "/api/dashboard", headers: { host, cookie } })).statusCode, 401);
});

test("mobile login rotates its prior session without revoking a browser cookie", async (context) => {
	const { app } = await createApp(context);
	const browser = await login(app, "reviewer", { host, origin: publicOrigin });
	const { name, value } = browser.cookies[0];
	const cookie = `${name}=${value}`;
	const first = await login(app, "student");
	const previous = { ...mobileHeaders, authorization: `Bearer ${first.json().sessionToken}`, cookie };
	const second = await login(app, "student", previous);
	assert.notEqual(first.json().sessionToken, second.json().sessionToken);
	assert.equal((await app.inject({ url: "/api/dashboard", headers: previous })).statusCode, 401);
	assert.equal((await app.inject({ url: "/api/dashboard", headers: { host, cookie } })).statusCode, 200);
});

test("local launchers can only probe an anonymous session and cannot log in or use business APIs", async (context) => {
	const { app } = await createApp(context);
	for (const origin of ["https://localhost", "capacitor://localhost"]) {
		const headers = { ...mobileHeaders, origin };
		const response = await app.inject({ url: "/api/session", headers });
		assert.equal(response.statusCode, 200, response.body);
		assert.equal(response.json().role, null);
		assert.equal(response.json().sessionToken, undefined);
		assert.equal(response.headers["access-control-allow-origin"], origin);
		assert.equal(response.headers["access-control-allow-credentials"], undefined);
		for (const changes of [{ cookie: "hu-study-session=ignored" }, { authorization: `Bearer ${"a".repeat(43)}` }]) {
			const denied = await app.inject({ url: "/api/session", headers: { ...headers, ...changes } });
			assert.equal(denied.statusCode, 403);
			assert.equal(denied.headers["access-control-allow-origin"], undefined);
		}
		for (const url of ["/api/dashboard", "/api/session?token=ignored"]) {
			assert.equal((await app.inject({ url, headers })).statusCode, 403);
		}
		assert.equal((await app.inject({ method: "HEAD", url: "/api/session", headers })).statusCode, 403);
		assert.equal((await app.inject({ method: "POST", url: "/api/login", headers,
			payload: { role: "student", passcode: passcodes.student } })).statusCode, 403);
	}
});

test("CORS preflights are restricted to the local anonymous session probe", async (context) => {
	const { app } = await createApp(context);
	for (const origin of ["https://localhost", "capacitor://localhost"]) {
		const headers = { host, origin, "access-control-request-method": "GET",
			"access-control-request-headers": "X-Hu-Study-Client" };
		const response = await app.inject({ method: "OPTIONS", url: "/api/session", headers });
		assert.equal(response.statusCode, 204, response.body);
		assert.equal(response.headers["access-control-allow-origin"], origin);
		assert.equal(response.headers.vary, "Origin");
		assert.equal(response.headers["access-control-allow-methods"], "GET");
		assert.equal(response.headers["access-control-allow-headers"], "x-hu-study-client");
		assert.equal(response.headers["access-control-allow-credentials"], undefined);
		for (const changes of [
			{ origin: "https://evil.example" }, { origin: "null" }, { origin: "https://localhost:444" }, { origin: publicOrigin },
			{ "access-control-request-method": "POST" }, { "access-control-request-method": "HEAD" },
			{ "access-control-request-headers": "x-hu-study-client,authorization" },
			{ "access-control-request-headers": "x-hu-study-client,cookie" },
			{ "access-control-request-headers": "content-type" }, { "access-control-request-headers": "x-hu-study-client," },
			{ cookie: "session=ignored" }, { authorization: "Bearer ignored" },
		]) {
			const denied = await app.inject({ method: "OPTIONS", url: "/api/session", headers: { ...headers, ...changes } });
			assert.equal(denied.statusCode, 403, denied.body);
			assert.equal(denied.headers["access-control-allow-origin"], undefined);
		}
		for (const url of ["/api/login", "/api/exams", "/api/session?probe=1"]) {
			assert.equal((await app.inject({ method: "OPTIONS", url, headers })).statusCode, 403);
		}
	}
});

test("API origins, App markers and the configured HTTPS host are enforced before login", async (context) => {
	const { app } = await createApp(context);
	for (const headers of [
		{ host, origin: "https://evil.example" }, { host, origin: "null" }, { host, origin: "https://localhost" },
		{ host, "x-hu-study-client": "mobile" }, { ...mobileHeaders, "x-hu-study-client": "browser" },
		{ ...mobileHeaders, origin: "https://evil.example" }, { ...mobileHeaders, origin: "null" },
		{ ...mobileHeaders, origin: `${publicOrigin}:444` }, { ...mobileHeaders, origin: "http://tutor.home.arpa" },
		{ host, origin: publicOrigin, authorization: `Bearer ${"a".repeat(43)}` },
	]) {
		const session = await app.inject({ url: "/api/session", headers });
		assert.equal(session.statusCode, 403, session.body);
		assert.equal(session.headers["access-control-allow-origin"], undefined);
		const deniedLogin = await app.inject({ method: "POST", url: "/api/login", headers,
			payload: { role: "reviewer", passcode: passcodes.reviewer } });
		assert.equal(deniedLogin.statusCode, 403, deniedLogin.body);
	}
	for (const wrongHost of ["other.home.arpa", `${host}:444`]) {
		assert.equal((await app.inject({ url: "/api/session", headers: { ...mobileHeaders, host: wrongHost } })).statusCode, 421);
	}
	assert.equal((await app.inject({ method: "POST", url: "/api/login", headers: mobileHeaders,
		payload: { role: "student", passcode: "invalid" } })).statusCode, 401);
});

test("loopback-only servers keep the browser path and do not enable App access", async (context) => {
	const { app } = await createApp(context, null);
	const browser = await login(app, "student", { host: "localhost:8787" });
	assert.equal(browser.json().sessionToken, undefined);
	assert.doesNotMatch(String(browser.headers["set-cookie"]), /; Secure/);
	for (const origin of ["https://localhost", "capacitor://localhost", "http://localhost:8787"]) {
		const headers = { ...mobileHeaders, host: "localhost:8787", origin };
		assert.equal((await app.inject({ url: "/api/session", headers })).statusCode, 403);
		const preflight = await app.inject({ method: "OPTIONS", url: "/api/session", headers: {
			...headers, "access-control-request-method": "GET", "access-control-request-headers": "x-hu-study-client",
		} });
		assert.equal(preflight.statusCode, 403);
		assert.equal(preflight.headers["access-control-allow-origin"], undefined);
	}
});

test("hijacked tutoring streams retain same-origin bearer authentication", async (context) => {
	const { app } = await createApp(context);
	const loginResult = await login(app, "student");
	const response = await app.inject({ method: "POST", url: "/api/tutor", headers: {
		...mobileHeaders, authorization: `Bearer ${loginResult.json().sessionToken}`,
	}, payload: { subject: "math", messages: [{ role: "user", content: "这题怎么检查？" }] } });
	assert.equal(response.statusCode, 200, response.body);
	assert.match(String(response.headers["content-type"]), /text\/event-stream/);
	assert.equal(response.headers["access-control-allow-origin"], undefined);
	assert.equal(response.headers["cache-control"], "no-store");
	assert.match(response.body, /event: delta\ndata: {"text":"先核对题意。"}/);
	assert.match(response.body, /event: done/);
});

test("native PDF downloads require bearer authentication and retain answer visibility rules", async (context) => {
	const { app, directory } = await createApp(context);
	const id = randomUUID();
	const store = new Store(join(directory, "study.sqlite"));
	try {
		store.addWorksheet({ id, subject: "math", title: "手机 PDF 权限测试", createdAt: new Date().toISOString(),
			mode: "review", uncoveredSkillIds: [], questions: [{ id: "q1", familyId: "f1", skillId: "math-number",
				difficulty: "basic", prompt: "1 + 1 = ?", acceptedAnswers: ["2"], solution: "2", maxScore: 2,
				rubric: "答案为 2", responseType: "exact" }] }, null);
	} finally {
		store.close();
	}
	const path = `/api/worksheets/${id}/pdf`;
	assert.equal((await app.inject({ url: `${path}/student`, headers: mobileHeaders })).statusCode, 401);
	const browser = await login(app, "reviewer", { host, origin: publicOrigin });
	const cookie = `${browser.cookies[0].name}=${browser.cookies[0].value}`;
	assert.equal((await app.inject({ url: `${path}/student`, headers: { ...mobileHeaders, cookie } })).statusCode, 401);
	const student = await login(app, "student");
	const headers = { ...mobileHeaders, authorization: `Bearer ${student.json().sessionToken}` };
	assert.equal((await app.inject({ url: `${path}/solutions`, headers })).statusCode, 403);
	const pdf = await app.inject({ url: `${path}/student?download=1`, headers });
	assert.equal(pdf.statusCode, 200, pdf.body);
	assert.equal(pdf.rawPayload.subarray(0, 5).toString(), "%PDF-");
	assert.equal(pdf.headers["content-type"], "application/pdf");
	assert.match(String(pdf.headers["content-disposition"]), /^attachment;/);
	assert.equal(pdf.headers["cache-control"], "no-store");
	assert.equal(pdf.headers["access-control-allow-origin"], undefined);
	assert.equal((await app.inject({ url: `${path}/student`, headers: { ...headers, origin: "https://localhost" } })).statusCode, 403);
});

test("server HTML and all client assets are served without caching and shell frames are blocked", async (context) => {
	const { app } = await createApp(context);
	const assets = (await readdir(new URL("../../client/", import.meta.url))).filter((name) => /\.(?:js|css)$/.test(name));
	assert.ok(assets.length > 5);
	for (const url of ["/", ...assets.map((name) => `/${name}`)]) {
		const response = await app.inject({ url, headers: { host } });
		assert.equal(response.statusCode, 200, `${url}: ${response.body}`);
		assert.equal(response.headers["cache-control"], "no-store", url);
		assert.match(String(response.headers["content-security-policy"]), /frame-src 'self'/);
		assert.doesNotMatch(String(response.headers["content-security-policy"]), /unsafe-inline|unsafe-eval/);
	}
	const native = await app.inject({ url: "/", headers: { host, "user-agent": "Mobile Safari HuStudyShell/1" } });
	assert.match(String(native.headers["content-security-policy"]), /frame-src 'none'/);
	assert.match(String(native.headers["content-security-policy"]), /frame-ancestors 'none'/);
	const unauthenticated = await app.inject({ url: "/api/dashboard", headers: { host, "user-agent": "HuStudyShell/1" } });
	assert.equal(unauthenticated.statusCode, 401);
});
