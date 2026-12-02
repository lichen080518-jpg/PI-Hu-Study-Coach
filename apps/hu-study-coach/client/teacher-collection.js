import { isNativeClient, loadImage, read, resourceUrl, send, submissionKey } from "./api.js";
import { bindNativePhotos, nativePhotoControls } from "./photo-input.js";
import { createQuestionImageViewer } from "./question-image.js";
import { bindForm, bindRecordDeletion, correctionReviewFacts, dateLabel, deleteRecordButton, empty, escape, examCounts, fullDateLabel, learningAdviceFacts, option, pageHeader, processIssueFacts, processIssueStatus,
	subjectOptions, subjects, table, verdictLabels, verdictStatus, wrongCauseCategories, wrongQuestionTypes } from "./ui.js";

const photoTypes = ["image/jpeg", "image/png", "image/webp"];
const maxPhotos = 12;
const maxPhotoBytes = 12 * 1024 * 1024;
const maxUploadBytes = 48 * 1024 * 1024;
const shanghaiDate = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai" });
const activeAnalyses = new Map();
const backToWrongBook = '<a class="button secondary" href="#errors">返回错题本</a>';

export function teacherPaperHref(paperId, { item, page } = {}) {
	const query = new URLSearchParams({ paper: paperId });
	if (item) query.set("item", item);
	if (page) query.set("page", page);
	return `#errors/collect?${query}`;
}

export function renderTeacherCollection(container, papers, session, subject) {
	const modelSettings = session.role === "reviewer" ? ' <a href="#settings">模型设置</a>' : "";
	container.innerHTML = `<div class="page">${pageHeader("拍照框选错题", "上传老师已批改的卷子，再逐题框选需要收录的错题。", backToWrongBook)}
		<section class="panel"><h2>上传照片</h2><form id="teacher-photo-form" class="stack">
			<div class="form-grid">
				<label class="field">试卷名称（可选）<input name="title" maxlength="120" placeholder="默认按科目和日期命名" /></label>
				<label class="field">科目<select name="subject">${subjectOptions(subject)}</select></label>
			</div>
			<div class="dropzone">
				<label for="teacher-photo-files">添加照片</label><input id="teacher-photo-files" type="file" accept="${photoTypes.join(",")}" multiple />
				${nativePhotoControls() || `<label for="teacher-photo-camera" class="small">拍摄一页</label><input id="teacher-photo-camera" type="file" accept="${photoTypes.join(",")}" capture="environment" />`}
				<p class="muted small">支持 JPG、PNG、WebP。最多 12 张，每张最多 12 MiB，合计最多 48 MiB。</p>
			</div>
			<div id="teacher-photo-list" aria-live="polite"></div>
			${session.modelProvider === "openai-codex" ? '<p class="notice">使用 OpenAI Codex 分析时，仅发送框选的截图。</p>' : ""}
			${session.visionAvailable ? "" : `<p class="notice">视觉模型暂不可用，可以先框选收录，再分析题型和错因。${modelSettings}</p>`}
			<p class="form-error" role="alert"></p><div><button class="button primary" type="submit">上传并框选</button></div>
		</form></section>
		<section class="panel"><h2>继续收录</h2>${table(["老师批改的试卷", "科目", "上传日期", "已框选"],
			papers.map((paper) => [
				`<a href="${escape(teacherPaperHref(paper.id))}">${escape(paper.title)}</a><p class="muted small">上传于 ${fullDateLabel(paper.createdAt)}</p>`,
				subjects[paper.subject], dateLabel(paper.createdAt), `${paper.incorrectCount + paper.correctCount + paper.uncertainCount} 题`,
			]), "暂无已上传照片。")}</section>
	</div>`;
	bindPhotoUpload(container);
}

function bindPhotoUpload(container) {
	const form = container.querySelector("#teacher-photo-form");
	const list = form.querySelector("#teacher-photo-list");
	const dropzone = form.querySelector(".dropzone");
	const feedback = form.querySelector(".form-error");
	const photos = [];
	let key = submissionKey();
	function showPhotos() {
		key = submissionKey();
		list.innerHTML = photos.length ? `<ol class="files">${photos.map((file, index) =>
			`<li class="list-row"><span>${index + 1}. ${escape(file.name)}</span><div class="row">
				<button class="button plain small" type="button" data-move="${index}"${index ? "" : " disabled"}>上移</button>
				<button class="button plain small" type="button" data-remove="${index}" aria-label="移除 ${escape(file.name)}">移除</button>
			</div></li>`).join("")}</ol>` : empty("尚未添加照片。");
	}
	function addPhotos(selection) {
		feedback.textContent = "";
		let total = photos.reduce((bytes, file) => bytes + file.size, 0);
		for (const file of selection) {
			if (photos.length === maxPhotos) {
				feedback.textContent = "已达到 12 张照片的上限。";
				break;
			}
			if (!photoTypes.includes(file.type) || file.size > maxPhotoBytes) {
				feedback.textContent = `无法添加 ${file.name}，请检查格式和大小。`;
				continue;
			}
			if (total + file.size > maxUploadBytes) {
				feedback.textContent = `添加 ${file.name} 会超出 48 MiB 的总大小限制。`;
				continue;
			}
			total += file.size;
			photos.push(file);
		}
		showPhotos();
	}
	for (const input of form.querySelectorAll('input[type="file"]')) {
		input.addEventListener("change", () => {
			addPhotos(input.files);
			input.value = "";
		});
	}
	bindNativePhotos(form, addPhotos);
	dropzone.addEventListener("dragover", (event) => {
		event.preventDefault();
		dropzone.classList.add("dragging");
	});
	dropzone.addEventListener("dragleave", () => dropzone.classList.remove("dragging"));
	dropzone.addEventListener("drop", (event) => {
		event.preventDefault();
		dropzone.classList.remove("dragging");
		addPhotos(event.dataTransfer.files);
	});
	list.addEventListener("click", (event) => {
		const { move, remove } = event.target.dataset;
		if (remove !== undefined) photos.splice(Number(remove), 1);
		else if (Number(move) > 0) {
			const index = Number(move);
			const [photo] = photos.splice(index, 1);
			photos.splice(index - 1, 0, photo);
		} else return;
		showPhotos();
	});
	form.addEventListener("input", () => { key = submissionKey(); });
	showPhotos();
	bindForm(container, "#teacher-photo-form", async (data) => {
		if (!photos.length) throw new Error("请先添加试卷照片。");
		const subject = data.get("subject");
		data.set("title", data.get("title").trim() || `${subjects[subject]}老师批改 · ${shanghaiDate.format()}`);
		for (const photo of photos) data.append("files", photo);
		const paper = await read("/teacher-papers", { method: "POST", body: data, headers: { "Idempotency-Key": key } });
		if (form.isConnected) location.hash = teacherPaperHref(paper.id);
	});
}

export function renderTeacherPaper(container, paper, session, skills, { item, page, notice, refresh }) {
	const id = encodeURIComponent(paper.id);
	const reviewer = session.role === "reviewer";
	const requestedItem = paper.items.findIndex((entry) => entry.id === item);
	const selectedIndex = requestedItem >= 0 ? requestedItem : paper.items.length - 1;
	const selectedPage = paper.attachments[page - 1] ? page : paper.items[selectedIndex]?.page ?? 1;
	const labels = new Map(skills.filter((skill) => skill.subject === paper.subject).map((skill) => [skill.id, skill.label]));
	const actions = `<div class="row">${backToWrongBook}<a class="button secondary" href="#errors/collect">返回收录入口</a>
		${reviewer ? deleteRecordButton("exams", paper) : ""}</div>`;
	container.innerHTML = `<div class="page">${pageHeader(paper.title, `${subjects[paper.subject]} · 老师已批改 · 上传于 ${fullDateLabel(paper.createdAt)}`, actions)}
		<div class="row">${examCounts(paper)}</div>
		<div class="review-layout">
			<section class="panel"><h2>原卷照片</h2>${paper.attachments.length ? `
				<label class="field">原卷页<select id="teacher-paper-page">${paper.attachments.map((file, index) =>
					option(String(index + 1), `${index + 1}. ${file.name}`, String(selectedPage))).join("")}</select></label>
				<div id="teacher-paper-original" class="stack"></div>
				<div><button id="collect-teacher-item" class="button primary" type="button" aria-haspopup="dialog">框选错题</button></div>`
				: empty("暂无原卷照片。")}</section>
			<section class="panel" id="teacher-paper-items"><h2>已收录题目</h2>${paper.items.length
				? `<div class="stack">${paper.items.map((entry, index) => collectedItem(paper, entry, labels,
					{ index, open: index === selectedIndex, reviewer, canTutor: session.modelAvailable })).join("")}</div>`
				: empty("选择原卷页，再框选一道老师批错的题。")}</section>
		</div>
	</div>`;
	if (reviewer) bindRecordDeletion(container, "exams", notice, () => { location.hash = "errors/collect"; });
	let viewer;
	function openImage(group, mode, cropActions) {
		viewer ??= createQuestionImageViewer(container);
		viewer(group, mode, cropActions);
	}
	container.querySelector("#teacher-paper-items").addEventListener("click", ({ target }) => {
		const button = target.closest("[data-teacher-preview]");
		if (button) openImage(button, "screenshot");
	});
	if (requestedItem >= 0) {
		const summary = container.querySelector(`#teacher-item-${requestedItem} > summary`);
		window.requestAnimationFrame(() => {
			if (summary?.isConnected) summary.focus();
		});
	}
	const releaseCollection = bindCollectionActions(container, paper, id, session, { notice, refresh, openImage });
	if (reviewer) {
		for (const [index, entry] of paper.items.entries()) {
			bindForm(container, `#correct-teacher-verdict-${index}`, async (data) => {
				const choice = data.get("verdict");
				const ignored = choice === "ignore";
				if (ignored ? entry.ignored : !entry.ignored && !entry.problemIssue && choice === entry.verdict) return;
				const update = ignored ? { id: entry.id, ignored } : { id: entry.id, verdict: choice, ignored };
				await send(`/exams/${id}/grade`, "PUT", { items: [update], revision: paper.revision });
				notice(ignored ? "已忽略此题。" : entry.ignored && choice === entry.verdict ? "已取消忽略。" : "判定已更新。");
				await refresh();
			});
		}
	}
	return () => {
		releaseCollection();
		viewer?.dispose();
	};
}

function bindCollectionActions(container, paper, id, session, { notice, refresh, openImage }) {
	const picker = container.querySelector("#teacher-paper-page");
	const original = container.querySelector("#teacher-paper-original");
	const collect = container.querySelector("#collect-teacher-item");
	const base = `/teacher-papers/${id}`;
	const analysisPath = (itemId) => `${base}/items/${encodeURIComponent(itemId)}/analysis`;
	let imageController;
	let releaseImage;
	function currentPaperQuery() {
		const [path, search] = location.hash.split("?");
		if (path !== "#errors/collect") return;
		const query = new URLSearchParams(search);
		if (query.get("paper") === paper.id) return query;
	}
	function refreshWhenViewerCloses() {
		if (!currentPaperQuery()) return;
		const dialog = container.querySelector(".question-image-dialog[open]");
		if (dialog) dialog.addEventListener("close", refresh, { once: true });
		else void refresh();
	}
	if (picker) {
		async function showPage() {
			imageController?.abort();
			releaseImage?.();
			releaseImage = undefined;
			imageController = new AbortController();
			const active = imageController;
			const page = Number(picker.value);
			const { name, url } = paper.attachments[page - 1];
			const path = `${base}/pages/${page}`;
			const open = isNativeClient() ? `<div><button class="button secondary" type="button" data-teacher-original data-image-path="${escape(path)}" data-image-page="${page}">打开原件</button></div>`
				: url.startsWith("/api/") ? `<div><a class="button secondary" href="${escape(resourceUrl(url.slice(4)))}" target="_blank" rel="noopener">打开原件</a></div>` : "";
			original.innerHTML = `<img class="original" alt="原卷第 ${page} 页 · ${escape(name)}" />${open}<p class="form-error small" role="alert"></p>`;
			const feedback = original.querySelector(".form-error");
			original.querySelector("[data-teacher-original]")?.addEventListener("click", (event) => openImage(event.currentTarget, "preview"));
			try { releaseImage = await loadImage(original.querySelector("img"), path, { signal: active.signal }); }
			catch (error) { if (!active.signal.aborted && feedback.isConnected) feedback.textContent = error.message; }
		}
		picker.addEventListener("change", () => {
			const query = currentPaperQuery();
			if (!query) return;
			query.set("page", picker.value);
			history.replaceState(history.state, "", `#errors/collect?${query}`);
			void showPage();
		});
		void showPage();
		collect.addEventListener("click", () => {
			const page = Number(picker.value);
			collect.dataset.imagePage = page;
			collect.dataset.imagePath = `${base}/pages/${page}`;
			let lastRegion;
			let requestId;
			openImage(collect, "crop", {
				label: "收录错题",
				save({ region }) {
					if (lastRegion !== region) {
						lastRegion = region;
						requestId = submissionKey();
					}
					return send(`${base}/items`, "POST", { page, region, requestId });
				},
				onSaved(_group, { item }) {
					if (item.teacherAnalysis === "pending" && session.visionAvailable) {
						startAnalysis(analysisPath(item.id), refreshWhenViewerCloses);
					}
					if (!collect.isConnected || !currentPaperQuery()) return;
					history.replaceState(history.state, "", teacherPaperHref(paper.id, { item: item.id, page }));
					notice("错题已收录。");
					void refresh();
				},
			});
		});
	}
	for (const button of container.querySelectorAll("[data-teacher-analyze]")) {
		const path = analysisPath(button.dataset.teacherAnalyze);
		const request = button.hasAttribute("data-teacher-reanalyze") ? { reanalyze: true } : {};
		const feedback = button.parentElement.querySelector(".form-error");
		function watch(analysis) {
			button.disabled = true;
			button.textContent = "正在分析…";
			feedback.textContent = "";
			void analysis.then((message) => {
				if (!message || !button.isConnected) return;
				feedback.textContent = message;
				button.textContent = "重试分析";
				button.disabled = false;
			});
		}
		const existing = activeAnalyses.get(path);
		if (existing) watch(existing);
		button.addEventListener("click", () => watch(startAnalysis(path, refreshWhenViewerCloses, request)));
	}
	return () => {
		imageController?.abort();
		releaseImage?.();
	};
}

function startAnalysis(path, refresh, request = {}) {
	const existing = activeAnalyses.get(path);
	if (existing) return existing;
	const analysis = send(path, "PUT", request).then(
		({ item }) => {
			if (item.teacherAnalysis !== "complete") return "暂未识别出完整题目，可稍后重试分析。";
			refresh();
			return "";
		},
		(error) => error.message,
	).finally(() => activeAnalyses.delete(path));
	activeAnalyses.set(path, analysis);
	return analysis;
}

function collectedItem(paper, item, labels, { index, open, reviewer, canTutor }) {
	const pending = item.teacherAnalysis === "pending";
	const analyzed = item.teacherAnalysis === "complete";
	const selected = item.ignored ? "ignore" : item.verdict;
	const tutor = `#tutor?exam=${encodeURIComponent(paper.id)}&item=${encodeURIComponent(item.id)}&subject=${paper.subject}`;
	const classification = analyzed
		? fact("题型", wrongQuestionTypes[item.questionType] ?? wrongQuestionTypes.unknown)
			+ fact("错因分类", wrongCauseCategories[item.causeCategory] ?? wrongCauseCategories.unknown) : "";
	const analysis = (pending || analyzed) && !item.ignored && (item.verdict === "incorrect" || item.processIssue || item.problemIssue)
		? `<div><button type="button" class="button secondary" data-teacher-analyze="${escape(item.id)}"${analyzed ? " data-teacher-reanalyze" : ""}>${analyzed ? "重新分析" : "分析题型与错因"}</button>
			<p class="form-error small" role="alert"></p></div>` : "";
	const gradeForm = reviewer ? `<details class="details-card"><summary>改判</summary><div>
		<form id="correct-teacher-verdict-${index}" class="stack">
			<label class="row">判定<select name="verdict">${Object.entries(verdictLabels).map(([key, label]) => option(key, label, selected)).join("")}${option("ignore", "忽略", selected)}</select></label>
			<p class="muted small">${item.ignored ? "选择原判定可取消忽略。" : "忽略后，错题本和复练选题会跳过本题。"}</p>
			${item.problemIssue ? '<p class="muted small">保存判定后将以复核结果处理题面问题。</p>' : ""}
			<p class="form-error" role="alert"></p><div><button class="button secondary" type="submit">保存改判</button></div>
		</form></div></details>` : "";
	const status = item.problemIssue ? '<span class="status pending">题面问题</span>'
		: item.processIssue && (item.answerVerdict ?? item.verdict) === "correct" ? "" : verdictStatus(item.verdict);
	const details = `<details class="details-card" id="teacher-item-${index}"${open ? " open" : ""}><summary><span class="muted small">${fullDateLabel(item.teacherCollectedAt ?? paper.createdAt)} · </span>第 ${escape(item.number)} 题
		${status} ${processIssueStatus(item.processIssue, item.answerVerdict ?? item.verdict)} ${item.ignored ? '<span class="status">已忽略</span>' : ""} ${pending ? '<span class="status pending">待分析</span>' : ""}</summary><div class="stack">
		<p class="text-wrap">${escape(item.prompt)}</p>
		<dl class="facts">${fact("题面问题", item.problemIssue)}${recognizedWork(item)}${correctionReviewFacts(item)}
			${processIssueFacts(item.processIssue)}${fact("知识点", labels.get(item.skillId))}${classification}
			${fact("分析说明", item.feedback)}${fact("错因", item.errorCause)}${learningAdviceFacts(item.wrongAnalysis?.learningAdvice ?? item.learningAdvice)}
			${fact("原卷依据", item.page == null ? "" : `第 ${item.page} 页`)}</dl>
		${analysis}${canTutor && !pending ? `<div><a class="button secondary" href="${tutor}">问这道题</a></div>` : ""}${gradeForm}</div></details>`;
	if (!item.imageRegion || (item.verdict === "correct" && !item.processIssue && !item.problemIssue)) return details;
	const label = `第 ${escape(item.number)} 题`;
	const imagePath = `/exams/${encodeURIComponent(paper.id)}/items/${encodeURIComponent(item.id)}/image`;
	return `<div class="exam-item-source"><button class="button plain small" type="button" data-teacher-preview
		data-image-path="${escape(imagePath)}" data-image-page="${escape(item.page)}" data-image-label="${label} · 原题截图"
		aria-label="查看原题 · ${label}" aria-haspopup="dialog">查看原题</button>${details}</div>`;
}

function recognizedWork(item) {
	if (item.teacherAnalysis !== "complete") return "";
	const correction = fact("订正笔记", item.correction);
	if (item.answerSeparation === "clear") return fact("原作答", item.response) + correction;
	if (item.answerSeparation === "uncertain") return correction + fact("作答区分", "部分笔迹暂无法确认属于原作答还是订正。");
	return fact("旧作答记录", item.response) + fact("作答区分", "旧记录待区分原作答与订正。");
}

function fact(label, value) {
	return value ? `<dt>${label}</dt><dd class="text-wrap">${escape(value)}</dd>` : "";
}
