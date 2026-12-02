// Exercises the shared HTML client in a real WebView-like browser with native capabilities replaced by local fakes.
import { strict as assert } from "node:assert";
import { createHash, randomUUID, X509Certificate } from "node:crypto";
import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright-core";
import sharp from "sharp";
import { buildApp } from "../src/app.ts";
import { Store } from "../src/store.ts";

const passcode = "test-mobile-reviewer-123";
const browserPath = process.env.CHROMIUM_BIN || "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const tutor = {
	available: true, visionAvailable: true,
	async mark() { throw new Error("Unexpected model call."); },
	async generatePractice() { throw new Error("Unexpected model call."); },
	async talk() { throw new Error("Unexpected model call."); },
};

test("server-hosted mobile pages reload, retain drafts and use authenticated images and native PDF actions", { timeout: 90_000 }, async (context) => {
	try { await access(browserPath); }
	catch { context.skip("Set CHROMIUM_BIN to a Chromium browser to run the mobile DOM integration test."); return; }
	const directory = await mkdtemp(join(tmpdir(), "hu-mobile-client-"));
	const fixtures = await seedData(directory);
	const clients = new Map();
	let app;
	// A real TLS hop lets Chromium add its browser-owned Fetch Metadata after request interception.
	const server = createServer({ key: testTlsKey, cert: testTlsCertificate }, (request, reply) => {
		void forward(request, reply).catch((error) => {
			context.diagnostic(error.message);
			reply.writeHead(500).end("Test forwarding failed.");
		});
	});
	await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
	const serviceOrigin = `https://127.0.0.1:${server.address().port}`;
	app = await buildApp({ logger: false, tutor, env: {
		TUTOR_DATA_DIR: directory, TUTOR_PUBLIC_ORIGIN: serviceOrigin, TUTOR_WEEKLY_ENABLED: "0",
		TUTOR_CODEX_AUTH_FILE: join(directory, "auth.json"),
		TUTOR_REVIEWER_PASSCODE: passcode, TUTOR_STUDENT_PASSCODE: "test-mobile-student-123",
	} });
	const publicKey = new X509Certificate(testTlsCertificate).publicKey.export({ format: "der", type: "spki" });
	const certificatePin = createHash("sha256").update(publicKey).digest("base64");
	const browser = await chromium.launch({ executablePath: browserPath, headless: true,
		args: [`--ignore-certificate-errors-spki-list=${certificatePin}`] });
	context.after(async () => {
		await browser.close();
		await new Promise((resolve) => server.close(resolve));
		await app.close();
		assert.equal(dirname(directory), resolve(tmpdir()));
		assert.ok(basename(directory).startsWith("hu-mobile-client-"));
		await rm(directory, { recursive: true, force: true });
	});

	async function forward(request, reply) {
		const client = clients.get(request.headers["x-hu-study-test-client"]);
		const url = new URL(request.url, serviceOrigin);
		const chunks = [];
		for await (const chunk of request) chunks.push(chunk);
		const headers = { ...request.headers };
		delete headers["content-length"];
		delete headers["x-hu-study-test-client"];
		if (url.pathname.startsWith("/api/")) {
			client?.requests.push({ path: url.pathname, method: request.method, authorization: headers.authorization,
				origin: headers.origin, site: headers["sec-fetch-site"], mode: headers["sec-fetch-mode"] });
		}
		const response = await app.inject({ method: request.method, url: `${url.pathname}${url.search}`, headers,
			payload: chunks.length ? Buffer.concat(chunks) : undefined });
		let body = response.rawPayload;
		if (headers["sec-fetch-dest"] === "document" && client) {
			client.documents.push(url.href);
			body = Buffer.from(response.body.replace("</head>", `<meta name="test-page-version" content="${client.pageVersion.value}"></head>`));
		}
		reply.writeHead(response.statusCode, responseHeaders(response.headers));
		reply.end(body);
	}

	async function openClient(testContext, { missingAbortAny = false } = {}) {
		const requests = [];
		const documents = [];
		const pageVersion = { value: "first" };
		const clientId = randomUUID();
		clients.set(clientId, { requests, documents, pageVersion });
		const browserContext = await browser.newContext({ viewport: { width: 412, height: 915 }, isMobile: true, hasTouch: true,
			userAgent: "Mozilla/5.0 HuStudyShell/1", extraHTTPHeaders: { "X-Hu-Study-Test-Client": clientId } });
		testContext.after(async () => {
			await browserContext.close();
			clients.delete(clientId);
		});
		await browserContext.addInitScript(({ png, missingAbortAny }) => {
			if (missingAbortAny) Object.defineProperty(AbortSignal, "any", { value: undefined, configurable: true });
			window.__settingsCalls = 0;
			window.__pdfCalls = [];
			window.__createdUrls = [];
			window.__revokedUrls = [];
			window.__galleryCount = 2;
			let photo = 0;
			function imageFile(name) {
				return new File([Uint8Array.from(atob(png), (character) => character.charCodeAt(0))], name, { type: "image/png" });
			}
			const createObjectURL = URL.createObjectURL.bind(URL);
			const revokeObjectURL = URL.revokeObjectURL.bind(URL);
			URL.createObjectURL = (blob) => {
				const url = createObjectURL(blob);
				window.__createdUrls.push(url);
				return url;
			};
			URL.revokeObjectURL = (url) => { window.__revokedUrls.push(url); revokeObjectURL(url); };
			// Native document-start injection precedes all server page modules.
			window.HuStudyNative = {
				version: 1,
				async takePhoto() {
					window.__resume?.();
					return imageFile(`camera-${++photo}.png`);
				},
				async choosePhotos() {
					window.__resume?.();
					return Array.from({ length: window.__galleryCount }, (_, index) => imageFile(`gallery-${index + 1}.png`));
				},
				async openPdf(file, action) { window.__pdfCalls.push({ file, action, hasSignal: file.signal instanceof AbortSignal }); },
				async openExternal() {},
				onResume(callback) { window.__resume = callback; },
				onBack(callback) { window.__back = callback; },
				async minimize() {},
				async openConnectionSettings() { window.__settingsCalls++; },
			};
		}, { png: fixtures.png.toString("base64"), missingAbortAny });
		const page = await browserContext.newPage();
		const errors = [];
		page.on("pageerror", (error) => errors.push(error.message));
		page.on("console", (message) => {
			if (message.type() === "error" && /Content Security Policy/.test(message.text())) errors.push(message.text());
		});
		testContext.after(() => assert.deepEqual(errors, [], "The shared mobile pages must not emit uncaught errors."));
		await page.goto(`${serviceOrigin}/`);
		await page.waitForFunction(() => document.querySelector("#main").getAttribute("aria-busy") === "false", null, { timeout: 5_000 }).catch(async (error) => {
			testContext.diagnostic(JSON.stringify({ errors, paths: requests.map(({ path }) => path), main: await page.locator("#main").textContent() }));
			throw error;
		});
		return { page, requests, documents, pageVersion };
	}

	await context.test("an unsupported manufacturer WebView shows an update message before contacting the server", async (child) => {
		const { page, requests } = await openClient(child, { missingAbortAny: true });
		await page.getByRole("heading", { name: "需要更新系统网页组件", exact: true }).waitFor();
		assert.deepEqual(requests, [], "Unsupported WebViews must not send a session probe or login request.");
		assert.equal(await page.locator("#sign-in").count(), 0);
		assert.equal(await page.locator(".connection-dialog").count(), 0);
		assert.equal(await page.locator("#main").getAttribute("aria-busy"), "false");
	});

	await context.test("the remote page uses its own origin and logs in without persisting an address or bearer token", async (child) => {
		const { page, requests, documents } = await openClient(child);
		await login(page);
		assert.deepEqual(documents, [`${serviceOrigin}/`]);
		assert.equal(await page.locator(".connection-address").textContent(), serviceOrigin);
		assert.equal(await page.locator("body.native-app").count(), 1);
		assert.ok(requests.some((request) => request.path === "/api/login" && request.method === "POST"));
		assert.ok(requests.some((request) => request.path === "/api/dashboard" && /^Bearer /.test(request.authorization)));
		assert.ok(requests.filter((request) => request.method === "GET").every((request) => request.site === "same-origin" && request.mode === "same-origin"));
		assert.ok(requests.filter((request) => request.method === "POST").every((request) => request.origin === serviceOrigin));
		assert.deepEqual(await page.evaluate(() => Object.entries(localStorage)), []);
		assert.equal(await page.evaluate(() => document.cookie), "");
	});

	await context.test("service settings return to the native connection page", async (child) => {
		const { page } = await openClient(child);
		await login(page);
		await page.getByRole("button", { name: "服务连接", exact: true }).click();
		assert.equal(await page.evaluate(() => window.__settingsCalls), 1);
		assert.equal(await page.locator(".connection-dialog").count(), 0);
		assert.deepEqual(await page.evaluate(() => Object.entries(localStorage)), []);
	});

	await context.test("refresh reloads updated HTML from the computer after protecting an unsent draft", async (child) => {
		const { page, documents, pageVersion } = await openClient(child);
		await login(page);
		assert.equal(await page.locator('meta[name="test-page-version"]').getAttribute("content"), "first");
		await navigate(page, "exams/upload");
		await page.getByLabel("试卷名称", { exact: true }).fill("未提交的数学卷");
		page.once("dialog", (dialog) => dialog.dismiss());
		await page.getByRole("button", { name: "刷新页面", exact: true }).click();
		assert.equal(documents.length, 1);
		assert.equal(await page.getByLabel("试卷名称", { exact: true }).inputValue(), "未提交的数学卷");
		page.once("dialog", (dialog) => dialog.dismiss());
		await page.getByRole("button", { name: "服务连接", exact: true }).click();
		assert.equal(await page.evaluate(() => window.__settingsCalls), 0);
		pageVersion.value = "updated-on-server";
		page.once("dialog", (dialog) => dialog.accept());
		await Promise.all([
			page.waitForNavigation(),
			page.getByRole("button", { name: "刷新页面", exact: true }).click(),
		]);
		await page.getByRole("heading", { name: "进入沪学伴", exact: true }).waitFor();
		assert.equal(await page.locator('meta[name="test-page-version"]').getAttribute("content"), "updated-on-server");
		assert.equal(documents.length, 2);
		assert.deepEqual(await page.evaluate(() => Object.entries(localStorage)), []);
	});

	await context.test("camera and gallery preserve an upload draft and enforce the twelve-page limit", async (child) => {
		const { page } = await openClient(child);
		await login(page);
		await navigate(page, "exams/upload");
		await page.getByLabel("试卷名称", { exact: true }).fill("未提交的数学卷");
		await page.getByRole("button", { name: "拍摄一页", exact: true }).click();
		await page.waitForFunction(() => document.querySelectorAll("#upload-list li").length === 1);
		await page.evaluate(() => { window.__galleryCount = 12; });
		await page.getByRole("button", { name: "从相册添加", exact: true }).click();
		await page.waitForFunction(() => document.querySelectorAll("#upload-list li").length === 12);
		assert.match(await page.locator("#upload-form .form-error").textContent(), /12 个文件的上限/);
		assert.equal(await page.getByLabel("试卷名称", { exact: true }).inputValue(), "未提交的数学卷");
		assert.match(await page.locator("#upload-list li").first().textContent(), /camera-1.png/);
		await page.locator('#upload-list [data-move="1"]').click();
		assert.match(await page.locator("#upload-list li").first().textContent(), /gallery-1.png/);
		await page.locator('#upload-list [data-remove="0"]').click();
		assert.equal(await page.locator("#upload-list li").count(), 11);
		await page.evaluate(() => window.__resume());
		assert.equal(await page.getByLabel("试卷名称", { exact: true }).inputValue(), "未提交的数学卷");
		assert.equal(await page.locator("#upload-list li").count(), 11);
	});

	await context.test("teacher-photo collection uses native inputs without losing the draft on resume", async (child) => {
		const { page } = await openClient(child);
		await login(page);
		await navigate(page, "errors/collect");
		await page.getByLabel("试卷名称（可选）", { exact: true }).fill("老师已批改的卷子");
		await page.getByRole("button", { name: "拍摄一页", exact: true }).click();
		await page.waitForFunction(() => document.querySelectorAll("#teacher-photo-list li").length === 1);
		await page.getByRole("button", { name: "从相册添加", exact: true }).click();
		await page.waitForFunction(() => document.querySelectorAll("#teacher-photo-list li").length === 3);
		assert.equal(await page.getByLabel("试卷名称（可选）", { exact: true }).inputValue(), "老师已批改的卷子");
		assert.equal(await page.locator("#teacher-photo-files").count(), 1, "File selection remains available.");
	});

	await context.test("original pages and wrong-question previews authenticate and revoke their blob URLs", async (child) => {
		const { page, requests } = await openClient(child);
		await login(page);
		await navigate(page, `exams/${fixtures.examId}`);
		await loadedImage(page, "#attachment-view img");
		const original = await page.locator("#attachment-view img").getAttribute("src");
		assert.ok(requests.some((request) => request.path.endsWith(`/attachments/${fixtures.attachments[0].id}`)
			&& /^Bearer /.test(request.authorization)));
		await page.locator("[data-question-preview]").click();
		await loadedImage(page, ".question-image-dialog img");
		const crop = await page.locator(".question-image-dialog img").getAttribute("src");
		assert.ok(requests.some((request) => request.path.endsWith(`/items/${fixtures.itemId}/image`) && /^Bearer /.test(request.authorization)));
		await page.locator(".question-image-dialog").getByRole("button", { name: "关闭", exact: true }).click();
		await page.waitForFunction((url) => window.__revokedUrls.includes(url), crop);
		await page.locator("#attachment-picker").selectOption(fixtures.attachments[1].id);
		await loadedImage(page, "#attachment-view img");
		await page.waitForFunction((url) => window.__revokedUrls.includes(url), original);
		await navigate(page, "errors");
		await page.locator("details[data-wrong-key] > summary").click();
		await loadedImage(page, "[data-screenshot] img");
		await navigate(page, "practice");
		await page.waitForFunction(() => window.__createdUrls.every((url) => window.__revokedUrls.includes(url)));
	});

	await context.test("PDF preview and share use native actions while online answers survive resume", async (child) => {
		const { page } = await openClient(child);
		await login(page);
		await navigate(page, `practice/${fixtures.worksheetId}`);
		await page.locator("#worksheet-attempt textarea").fill("尚未提交的答案");
		await page.getByRole("link", { name: "导出 / 分享学生卷 PDF", exact: true }).click();
		await page.getByRole("link", { name: "预览学生卷 PDF", exact: true }).click();
		const calls = await page.evaluate(() => window.__pdfCalls);
		assert.deepEqual(calls.map(({ action }) => action), ["share", "preview"]);
		for (const { file, hasSignal } of calls) {
			assert.ok(file.url.startsWith(`${serviceOrigin}/api/worksheets/${fixtures.worksheetId}/pdf/student`));
			const headers = Object.fromEntries(Object.entries(file.headers).map(([key, value]) => [key.toLowerCase(), value]));
			assert.match(headers.authorization, /^Bearer [A-Za-z0-9_-]{43}$/);
			assert.equal(headers["x-hu-study-client"], "mobile");
			assert.equal(hasSignal, true, "Native downloads receive the current connection's cancellation signal.");
			assert.ok(file.fileName.endsWith(".pdf"));
			assert.equal(new URL(file.url).searchParams.has("token"), false);
		}
		await page.evaluate(() => window.__resume());
		assert.equal(await page.locator("#worksheet-attempt textarea").inputValue(), "尚未提交的答案");
	});

	await context.test("a revoked server session returns to login and cancels native downloads", async (child) => {
		const { page, requests } = await openClient(child);
		await login(page);
		await navigate(page, `practice/${fixtures.worksheetId}`);
		await page.getByRole("link", { name: "预览学生卷 PDF", exact: true }).click();
		const authorization = requests.find((request) => request.path === "/api/dashboard").authorization;
		const logout = await app.inject({ method: "POST", url: "/api/logout", headers: {
			host: new URL(serviceOrigin).host, origin: serviceOrigin, "x-hu-study-client": "mobile", authorization,
		} });
		assert.equal(logout.statusCode, 204);
		await navigate(page, "errors");
		await page.getByRole("heading", { name: "进入沪学伴", exact: true }).waitFor();
		assert.equal(await page.locator("#navigation").isHidden(), true);
		assert.equal(await page.evaluate(() => window.__pdfCalls[0].file.signal.aborted), true);
		assert.deepEqual(await page.evaluate(() => Object.entries(localStorage)), []);
	});

	await context.test("logout clears the local session and cancels native downloads when the computer is offline", async (child) => {
		const { page } = await openClient(child);
		await login(page);
		await navigate(page, `practice/${fixtures.worksheetId}`);
		await page.getByRole("link", { name: "预览学生卷 PDF", exact: true }).click();
		await page.route(`${serviceOrigin}/api/logout`, (route) => route.abort("internetdisconnected"));
		await page.getByRole("button", { name: "退出", exact: true }).click();
		await page.getByRole("heading", { name: "进入沪学伴", exact: true }).waitFor();
		assert.equal(await page.locator("#navigation").isHidden(), true);
		assert.equal(await page.evaluate(() => window.__pdfCalls[0].file.signal.aborted), true);
		assert.deepEqual(await page.evaluate(() => Object.entries(localStorage)), []);
	});
});

async function login(page) {
	assert.equal(await page.getByLabel("身份", { exact: true }).count(), 1, await page.locator("#main").textContent());
	await page.getByLabel("身份", { exact: true }).selectOption("reviewer");
	await page.getByLabel("访问口令", { exact: true }).fill(passcode);
	await page.getByRole("button", { name: "登录", exact: true }).click();
	await page.getByRole("heading", { name: "学习总览", exact: true }).waitFor();
}

async function navigate(page, hash) {
	await page.evaluate((target) => { location.hash = target; }, hash);
	await page.waitForFunction((target) => location.hash === `#${target}` && document.querySelector("#main").getAttribute("aria-busy") === "false", hash);
}

async function loadedImage(page, selector) {
	await page.waitForFunction((selector) => {
		const image = document.querySelector(selector);
		return image?.getAttribute("src")?.startsWith("blob:") && image.complete && image.naturalWidth > 0;
	}, selector);
}

function responseHeaders(headers) {
	const result = {};
	for (const [key, value] of Object.entries(headers)) {
		if (["content-length", "transfer-encoding", "connection"].includes(key)) continue;
		result[key] = Array.isArray(value) ? value.join(", ") : String(value);
	}
	return result;
}

async function seedData(directory) {
	const attachmentsDirectory = join(directory, "attachments");
	await mkdir(attachmentsDirectory);
	const png = await sharp({ create: { width: 400, height: 600, channels: 3, background: "white" } }).png().toBuffer();
	const attachments = [1, 2].map((page) => ({ id: randomUUID(), name: `page-${page}.png`, mimeType: "image/png", path: `page-${page}.png` }));
	for (const { path } of attachments) await writeFile(join(attachmentsDirectory, path), png);
	const now = new Date().toISOString();
	const examId = randomUUID();
	const itemId = randomUUID();
	const worksheetId = randomUUID();
	const store = new Store(join(directory, "study.sqlite"));
	try {
		const exam = { id: examId, title: "手机原卷测试", subject: "math", status: "review", error: null,
			createdAt: now, updatedAt: now, obtained: null, possible: null, worksheetId: null, revision: 0,
			referenceText: "", attachments, items: [] };
		assert.ok(store.createExam(exam, randomUUID()));
		assert.ok(store.saveGrade(exam, { status: "published", referenceText: "", obtained: null, possible: null, items: [{
			id: itemId, number: "1", prompt: "解方程 2x=6。", response: "x=2", verdict: "incorrect", maxScore: null, score: null,
			referenceAnswer: "x=3", rubric: "", feedback: "把答案代回等式检查。", skillId: "math.linear-equation",
			errorCause: "除法计算错误", page: 1, evidence: "第一行", difficulty: "standard", requiresReview: false,
			imageRegion: { x: 100, y: 100, width: 500, height: 400 },
		}] }));
		assert.ok(store.addWorksheet({ id: worksheetId, title: "手机 PDF 测试", subject: "math", mode: "review", createdAt: now,
			uncoveredSkillIds: [], questions: [{ id: randomUUID(), familyId: "math/standard", skillId: "math.linear-equation",
				difficulty: "standard", prompt: "解方程 3x=12。", acceptedAnswers: ["4"], solution: "两边同时除以3。",
				rubric: "答案正确得1分。", maxScore: 1, responseType: "exact" }] }, null));
	} finally { store.close(); }
	return { png, examId, itemId, worksheetId, attachments };
}

// This public test fixture is trusted only by its SPKI pin in the isolated browser, never by the OS or App.
const testTlsKey = `-----BEGIN PRIVATE KEY-----
MIIEvgIBADANBgkqhkiG9w0BAQEFAASCBKgwggSkAgEAAoIBAQCynO09TiyTv8my
20295yA0Ry8Ztl0TSNAQXMB/tAv/He7qmSt396n9xc91MS+C81gajsnCBHa74hXW
tlCA5HXGIMM1BYJrrfjC9dMtW0fFdSFaw6cdMuJ3YQ16R3npsx7kDKf6K50Ei9E4
Gg1KhiGRp9ClgSPEPJDGeS1W5ABzQzXlyjwr/9DUwN5lFIkoIrtsloR9m7Sn/Bpw
ZQMxlgdP7EuSyJ6v5eQsRSzoltsHo/ZvYoDHqQVLBbsKXhtCVyGIoFkJLfZo1jSm
8JumjPP52oNLRWwF9h7i2DFO2CXkz6S/mK3R9yW+aS9YXHa/EM54ufW+pqnDX/QQ
tojT/XWHAgMBAAECggEADUiSdD6+Hfbjf0PEEl2ADaNFo3nmjiqaHr1nK5guVDjb
reLaUr++irsNZL/Vsr16Te9UnfNLCUoVKbTBY/SZtbR2EBlqy6tSlt1FaVgijFLb
ui5W3VsNcKdtIyzxqinCIF+4lmhr8wya8LsvRd2X3YdHgyeJi2ydr8UPVCj8x5WW
K/G7SjWUQ6xA+/x76r5NM9Cw63Cd0xNRpHWJOt+BB9+L1IxoLRdgHz2pqEoq+2Ry
rGkgQLVCbWYKqeon38gECFTqHy5GS7B/e83OkfmCd0TMhU27DyurriGGGrXh/7Jh
5FUHIl38l5DT/ZHu5cVVrTjBGYLQtj1SdlUCersb4QKBgQDjxVUPiJAWJd/97k8s
iOwg0T3s+Uy8stfl9byJdgfCKlFbhmpS2MJ+vUwOJsQRTbzTMxPq+Ef1utOkk6uo
N7UZvSwlw7YuIbAXqWq8mhirkQgdUK1tiDhbtzywaHJjDiJRY8S2r6ujupIMmKDr
wjvIM1YXeEqefnSwV4MaP3tvKQKBgQDIv+ynO0n+DsJg7I6IQdCbIDyBczXLv7en
Tq+9d3JVJZMuBWw6vnnJTQ3fT6VyI9IFCrw4OMRgNHb+1JDzTrWUOX5dtJZGBXPk
P71r7avUZX+8vhLGdCTE3Ix4KzQ/IaklNJjaEVLPkDbAgkizqAv+QhxrVts+lPaS
oc2ZPi5FLwKBgQDWS+cHwliuPdxMsVZUdE6VYch9mOCV+T4f4eANBLuv9tis3/5R
DBeR3tAb0GVQUm+B1eC7hfVOQQS3JyiuEBuXp+BNd6GELbXbzU3bPLBRWxbjXfCN
yUgdIn07DEny4G1xXgjKSOWYGgUnTMK6jfhpF8O8OTUbgaaP8wYqP+gGYQKBgQCu
cxH89SnEjCDgR1FJGSBlXasWtv59s3mt+1P+qqkBUyjGKlI17kY45yvx7e2Q9Y3R
cdXEaZhFHfJ2WlQoCzMBvsCQP5kC+kQOilFaU+wpI5bQdsAsEsvNAvdSigDaB69M
NJvLjJhQ5TqfKdhxvsvFRMAbixv1E0/+dnsK+x0MYwKBgDEEd2e2a+j/qWDz9BLJ
pBqB5TVaQpoGFnYGwDvB2qfvpIgQv1bSWo+KqClIa42k3MOICV1gfizpfjeqLpHu
WJZic5EhCFpe1BBRC117qApHFDPvmDQ2ntfkrZ1AvVlJPI1taxONv5WvBLArOuYj
e/uXilzzIyNpMkgPTO+OaMlv
-----END PRIVATE KEY-----`;

const testTlsCertificate = `-----BEGIN CERTIFICATE-----
MIIDJzCCAg+gAwIBAgIUSBKfduNMn2eYo0SKsmAlIS408/4wDQYJKoZIhvcNAQEL
BQAwFDESMBAGA1UEAwwJMTI3LjAuMC4xMCAXDTI2MTEzMDA4NTYwN1oYDzIxMjYx
MTA2MDg1NjA3WjAUMRIwEAYDVQQDDAkxMjcuMC4wLjEwggEiMA0GCSqGSIb3DQEB
AQUAA4IBDwAwggEKAoIBAQCynO09TiyTv8my20295yA0Ry8Ztl0TSNAQXMB/tAv/
He7qmSt396n9xc91MS+C81gajsnCBHa74hXWtlCA5HXGIMM1BYJrrfjC9dMtW0fF
dSFaw6cdMuJ3YQ16R3npsx7kDKf6K50Ei9E4Gg1KhiGRp9ClgSPEPJDGeS1W5ABz
QzXlyjwr/9DUwN5lFIkoIrtsloR9m7Sn/BpwZQMxlgdP7EuSyJ6v5eQsRSzoltsH
o/ZvYoDHqQVLBbsKXhtCVyGIoFkJLfZo1jSm8JumjPP52oNLRWwF9h7i2DFO2CXk
z6S/mK3R9yW+aS9YXHa/EM54ufW+pqnDX/QQtojT/XWHAgMBAAGjbzBtMB0GA1Ud
DgQWBBT5XutB7ZPnLkJWCN8yCtJnOot93jAfBgNVHSMEGDAWgBT5XutB7ZPnLkJW
CN8yCtJnOot93jAPBgNVHRMBAf8EBTADAQH/MBoGA1UdEQQTMBGHBH8AAAGCCWxv
Y2FsaG9zdDANBgkqhkiG9w0BAQsFAAOCAQEAJbC11OEGYQsNVOSWYXthR0YdNkvY
OWnKo1YbooNn0x88fGco/QadRoIXj3PQLHGJ1eGwoITB0exS7tttCikJKJ9EHK8l
vrsF/r7zEB759FEQdxH6zHvSNoRJKlyfhuWURNkUrPX9+VZ40H0DgTLKPhFSgOjM
cDrfH4kFFfnquYTwLsDQ30YuRQnYDTvlPCB69VZnqDlZwNdNECzn37ijulkxAz8Q
MPa/ypmW5JQx7NobnGtivGtcSoYeV84s3FW2k8kpvP/Gd6Uc9jqy9B4L3Zp/MgZu
LQgZo6vBVabth6cThZdcF68gKG6EGtdTWz5dbsgPQJigkfLqSVymvntkjw==
-----END CERTIFICATE-----`;
