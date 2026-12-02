import { clearClientSession, isNativeClient, read, send } from "./api.js";
import { initializeConnection } from "./connection.js";
import { renderOverview, renderWrong } from "./dashboard.js";
import { renderModelSettings } from "./model-settings.js";
import { renderExam, renderExams, renderUpload } from "./papers.js";
import { renderTeacherCollection, renderTeacherPaper, teacherPaperHref } from "./teacher-collection.js";
import { renderTutor } from "./tutor.js";
import { getNativePlatform } from "./platform.js";
import { bindForm, empty, pageHeader, subjects } from "./ui.js";
import { renderWorksheet, renderWorksheets } from "./worksheets.js";

const main = document.querySelector("#main");
const navigation = document.querySelector("#navigation");
const account = document.querySelector("#account");
const notices = document.querySelector("#notices");
const chats = new Map();
const sections = new Set(["overview", "exams", "errors", "practice", "tutor", "settings"]);
let session;
let skills;
let version = 0;
let cleanup;
let noticeTimer;

function notice(message) {
	const content = document.createElement("p");
	content.textContent = message;
	notices.replaceChildren(content);
	window.clearTimeout(noticeTimer);
	noticeTimer = window.setTimeout(() => notices.replaceChildren(), 3800);
}

function route() {
	const [locationPath, query = ""] = location.hash.slice(1).split("?");
	const [section, key] = locationPath.split("/");
	let id;
	try { id = key ? decodeURIComponent(key) : undefined; } catch { id = undefined; }
	return { section: sections.has(section) ? section : "overview", id, query: new URLSearchParams(query) };
}

async function renderRoute(focus = false) {
	if (!session?.role) return;
	const { section, id, query } = route();
	if (section === "settings" && session.role !== "reviewer") {
		location.replace("#overview");
		return;
	}
	if (section === "exams" && id === "upload" && query.get("source") === "teacher" && !query.has("worksheet")) {
		query.delete("source");
		location.replace(`#errors/collect${query.size ? `?${query}` : ""}`);
		return;
	}
	const currentVersion = ++version;
	for (const link of navigation.querySelectorAll("[data-section]")) {
		if (link.dataset.section === section) link.setAttribute("aria-current", "page");
		else link.removeAttribute("aria-current");
	}
	cleanup?.();
	cleanup = undefined;
	main.setAttribute("aria-busy", "true");
	if (focus) main.innerHTML = '<p class="state" role="status">正在加载…</p>';
	const examId = query.get("exam");
	const itemId = query.get("item");
	const worksheetId = query.get("worksheet");
	const teacherCollection = section === "errors" && id === "collect";
	const teacherPaperId = teacherCollection ? query.get("paper") : null;
	const dashboardNeeded = section === "overview" || (section === "errors" && !teacherPaperId)
		|| ((section === "practice" || section === "exams") && !id);
	let detailRequest;
	if (section === "exams" && id && id !== "upload") detailRequest = read(`/exams/${encodeURIComponent(id)}`);
	if (section === "exams" && id === "upload" && worksheetId) detailRequest = read(`/worksheets/${encodeURIComponent(worksheetId)}`);
	if (section === "practice" && id) detailRequest = read(`/worksheets/${encodeURIComponent(id)}`);
	if (section === "tutor" && examId && itemId) detailRequest = read(`/exams/${encodeURIComponent(examId)}`);
	if (section === "settings") detailRequest = read("/model-settings");
	if (teacherPaperId) detailRequest = read(`/teacher-papers/${encodeURIComponent(teacherPaperId)}`);
	const sessionNeeded = section === "tutor" || (section === "exams" && id) || teacherCollection;
	try {
		const [dashboard, detail, access] = await Promise.all([
			dashboardNeeded ? read("/dashboard") : null,
			detailRequest,
			sessionNeeded ? read("/session") : null,
		]);
		if (version !== currentVersion) return;
		if (access && !access.role) return showLogin("登录已过期，请重新登录。");
		if (access) session = access;
		const options = { notice, reload: () => version === currentVersion ? renderRoute() : undefined };
		switch (section) {
			case "overview": cleanup = renderOverview(main, dashboard, session); break;
			case "errors":
				if (teacherPaperId) {
					const refresh = () => {
						const current = route();
						if (current.section === "errors" && current.id === "collect" && current.query.get("paper") === teacherPaperId) {
							return renderRoute();
						}
					};
					cleanup = renderTeacherPaper(main, detail, session, skills, { notice, refresh, item: itemId, page: Number(query.get("page")) });
				} else if (teacherCollection) {
					const subject = query.get("subject");
					renderTeacherCollection(main, dashboard.teacherPapers, session, Object.hasOwn(subjects, subject) ? subject : "math");
				} else cleanup = renderWrong(main, dashboard, skills, session, options.notice);
				break;
			case "exams":
				if (id === "upload") {
					const subject = query.get("subject");
					renderUpload(main, session, detail, Object.hasOwn(subjects, subject) ? subject : "math");
				} else if (detail?.source === "teacher") {
					location.replace(teacherPaperHref(id, { item: itemId, page: query.get("page") }));
					return;
				} else if (id) cleanup = renderExam(main, detail, session, skills, { ...options, item: itemId });
				else renderExams(main, dashboard.exams, session, options);
				break;
			case "practice":
				if (id) renderWorksheet(main, detail, session, skills, options);
				else renderWorksheets(main, dashboard, session, options);
				break;
			case "settings":
				cleanup = renderModelSettings(main, detail, { ...options, examId, refreshSession: async () => {
					const access = await read("/session");
					if (version !== currentVersion) return;
					if (!access.role) showLogin("登录已过期，请重新登录。");
					else session = access;
				} });
				break;
			case "tutor": {
				const item = detail?.items.find((entry) => entry.id === itemId);
				cleanup = renderTutor(main, session, chats, {
					subject: detail?.subject ?? query.get("subject"), examId: item ? examId : undefined,
					itemId: item?.id, itemNumber: item?.number, examTitle: detail?.title,
				});
				break;
			}
		}
		if (focus) {
			main.focus({ preventScroll: true });
			window.scrollTo(0, 0);
		}
	} catch (error) {
		if (version !== currentVersion) return;
		if (error.status === 401) showLogin();
		else renderFailure(error, () => renderRoute());
	} finally {
		if (version === currentVersion) main.setAttribute("aria-busy", "false");
	}
}

function showLogin(message = "") {
	version += 1;
	session = null;
	skills = null;
	chats.clear();
	cleanup?.();
	cleanup = undefined;
	navigation.hidden = true;
	account.hidden = true;
	main.setAttribute("aria-busy", "false");
	main.innerHTML = `<section class="panel sign-in">${pageHeader("进入沪学伴", "上海中学生一对一学习助手")}
		<form id="sign-in" class="stack">
		<label class="field">身份<select name="role" aria-label="身份"><option value="student">学生</option><option value="reviewer">复核人</option></select></label>
		<label class="field">访问口令<input name="passcode" type="password" maxlength="200" required autocomplete="current-password" /></label>
		<p class="form-error" role="alert"></p><div><button class="button primary" type="submit">登录</button></div>
		</form></section>`;
	main.querySelector(".form-error").textContent = message;
	bindForm(main, "#sign-in", async (data) => {
		const access = await send("/login", "POST", Object.fromEntries(data));
		await showApp(access);
	});
}

async function showApp(access) {
	const catalog = await read("/skills");
	session = access;
	skills = catalog.skills;
	navigation.querySelector('[data-section="settings"]').hidden = session.role !== "reviewer";
	navigation.hidden = false;
	account.innerHTML = `<span class="small">${session.role === "reviewer" ? "复核人" : "学生"}</span><button type="button" class="button plain small">退出</button>`;
	account.hidden = false;
	account.querySelector("button").addEventListener("click", async (event) => {
		const button = event.currentTarget;
		button.disabled = true;
		try {
			await read("/logout", { method: "POST", ...(isNativeClient() ? { signal: AbortSignal.timeout(8_000) } : {}) });
			showLogin();
		} catch (error) { notice(isNativeClient() ? "已在本机退出登录。" : error.message); }
		finally {
			if (isNativeClient()) { clearClientSession(); showLogin(); }
			button.disabled = false;
		}
	});
	await renderRoute(true);
}

function renderFailure(error, retry) {
	main.setAttribute("aria-busy", "false");
	main.innerHTML = `<section class="panel">${pageHeader("页面加载失败")}${empty(error.message)}<div><button type="button" class="button secondary">重试</button></div></section>`;
	main.querySelector("button").addEventListener("click", retry);
}

async function connect() {
	try {
		const access = await read("/session", isNativeClient() ? { signal: AbortSignal.timeout(12_000) } : undefined);
		if (access.role) await showApp(access);
		else showLogin();
	} catch (error) {
		if (error.name === "AbortError") return;
		renderFailure(error, connect);
	}
}

window.addEventListener("hashchange", () => renderRoute(true));
window.addEventListener("study-session-expired", () => showLogin("登录已过期，请重新登录。"));
document.querySelector(".skip-link").addEventListener("click", (event) => {
	event.preventDefault();
	main.focus();
});
const native = getNativePlatform();
// A manufacturer's WebView can be older than its Android version; check the APIs at the native platform boundary.
const clientSupported = !native || [AbortSignal.any, AbortSignal.timeout, AbortSignal.prototype.throwIfAborted,
	crypto.randomUUID, document.createElement("dialog").showModal].every((feature) => typeof feature === "function");
if (clientSupported) initializeConnection(notice);
if (native && clientSupported) {
	native.onResume(() => {
		if (document.querySelector("dialog[open]") || main.querySelector("form[data-dirty]")) return;
		if (!session?.role) return;
		const active = document.activeElement;
		if (active?.matches("input, textarea, select") || route().section === "tutor") return;
		// Preserve forms and unsent answers; detail/list screens can safely refresh their server-owned state.
		const current = route();
		if (current.section === "settings" || current.id === "upload" || current.section === "practice" && current.id || current.id === "collect") return;
		void renderRoute();
	});
	native.onBack(() => {
		const dialog = [...document.querySelectorAll("dialog[open]")].at(-1);
		if (dialog) {
			if (dialog.dispatchEvent(new Event("cancel", { cancelable: true }))) dialog.close();
			return;
		}
		if (!session?.role || !location.hash || location.hash === "#overview") { void native.minimize(); return; }
		const current = route();
		location.hash = current.id ? `#${current.section}` : "#overview";
	});
}
for (const event of ["input", "change"]) {
	main.addEventListener(event, (event) => {
		const form = event.target.closest("form");
		if (form) form.dataset.dirty = "";
	});
}
if (clientSupported) await connect();
else {
	main.setAttribute("aria-busy", "false");
	main.innerHTML = `<section class="panel sign-in">${pageHeader("需要更新系统网页组件")}
		<p>当前系统的网页组件缺少沪学伴需要的能力。Android 请更新 Android System WebView 或厂商网页组件后重试；iPhone 需要 iOS 17.4 或更新版本。</p></section>`;
}
