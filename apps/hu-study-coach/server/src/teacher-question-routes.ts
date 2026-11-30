import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Tutor } from "./ai.ts";
import { groundProcessIssue } from "./answer-evidence.ts";
import { type Exam, type ExamItem, type QuestionRegion, questionRegionSchema, type StoredAttachment, subjectSchema,
	type TeacherQuestionAnalysis } from "./contracts.ts";
import { MAX_PAGES } from "./exam-pages.ts";
import { isExamMistake } from "./exam-results.ts";
import { requireExam } from "./exam-routes.ts";
import { readGradingTimeouts } from "./grading-timeouts.ts";
import { examDetail, examSummary, HttpError, parse, setFileHeaders } from "./http.ts";
import { readQuestionDetail, readQuestionPage } from "./question-images.ts";
import type { Security } from "./security.ts";
import type { Store } from "./store.ts";
import { TutorError } from "./tutor-error.ts";
import { collectUpload, discardUpload } from "./uploads.ts";

const uploadSchema = z.object({ title: z.string().trim().min(1).max(120), subject: subjectSchema });
const pageSchema = z.number().int().min(1).max(MAX_PAGES);
const selectionSchema = z.strictObject({ page: pageSchema, region: questionRegionSchema, requestId: z.uuid() });
const analysisRequestSchema = z.strictObject({ reanalyze: z.boolean().default(false) });
const maxTeacherItems = 120;
const defaultGradingRequestBudgetMs = readGradingTimeouts({}).maxDurationMs * 2 + 1_000;

/** Collects teacher-marked selections and diagnoses their cropped images independently of grading. */
export function registerTeacherQuestionRoutes(app: FastifyInstance, store: Store, auth: Security, getTutor: () => Tutor,
	attachmentsDir: string): void {
	const inFlight = new Set<string>();
	app.post("/api/teacher-papers", async (request, reply) => {
		auth.requireRole(request);
		const uploadId = parse(z.uuid(), request.headers["idempotency-key"] ?? randomUUID(), "上传编号格式有误。");
		// The same client identifier may be retried independently by either upload flow.
		const requestKey = `teacher:${uploadId}`;
		const existing = store.findExamByRequest(requestKey);
		if (existing) {
			request.raw.resume();
			return reply.code(202).send(examSummary(existing));
		}
		const attachments: StoredAttachment[] = [];
		let committed = false;
		try {
			const { title, subject } = parse(uploadSchema, await collectUpload(request, attachmentsDir, attachments));
			if (attachments.some(({ mimeType }) => mimeType === "application/pdf")) {
				throw new HttpError(422, "老师已批改的试卷请直接上传 JPG、PNG 或 WebP 照片。");
			}
			const now = new Date().toISOString();
			const exam: Exam = {
				id: randomUUID(), title, subject, source: "teacher", worksheetId: null,
				referenceText: "", attachments, items: [], status: "published", error: null,
				createdAt: now, updatedAt: now, revision: 0, obtained: null, possible: null,
			};
			committed = store.createExam(exam, requestKey);
			const saved = committed ? exam : store.findExamByRequest(requestKey);
			if (!saved) throw new HttpError(409, "原卷记录已更新，请重新上传。");
			return reply.code(202).send(examSummary(saved));
		} finally {
			if (!committed) await discardUpload(attachmentsDir, attachments);
		}
	});

	app.get<{ Params: { id: string } }>("/api/teacher-papers/:id", async (request) => {
		const role = auth.requireRole(request);
		const exam = requireTeacherExam(store, request.params.id);
		return examDetail(exam, role, null);
	});

	app.get<{ Params: { id: string; page: string } }>("/api/teacher-papers/:id/pages/:page", async (request, reply) => {
		auth.requireRole(request);
		const exam = requireTeacherExam(store, request.params.id);
		const page = parse(z.coerce.number().pipe(pageSchema), request.params.page, "原卷页码有误。");
		const image = await readQuestionPage(exam, page, attachmentsDir, request.signal);
		setFileHeaders(reply, "image/jpeg", "原卷页面.jpg");
		return reply.send(image);
	});

	app.post<{ Params: { id: string } }>("/api/teacher-papers/:id/items", async (request, reply) => {
		auth.requireRole(request);
		const exam = requireTeacherExam(store, request.params.id);
		const { page, region, requestId } = parse(selectionSchema, request.body, "请在原卷页上框选一道错题。");
		if (page > exam.attachments.length) throw new HttpError(404, "没有找到该题的原卷页。");
		const existing = exam.items.find((item) => item.id === requestId)
			?? exam.items.find((item) => item.page === page && sameRegion(region, item.imageRegion));
		if (existing) return { item: existing };
		if (exam.items.length >= maxTeacherItems) throw new HttpError(422, `每份原卷最多收录 ${maxTeacherItems} 道错题。`);
		const item: ExamItem = {
			id: requestId, number: String(exam.items.length + 1), prompt: "已框选原题，题干待识别。", response: "",
			verdict: "incorrect", maxScore: null, score: null, referenceAnswer: "", rubric: "", evidence: "",
			feedback: "", errorCause: "", skillId: null, difficulty: "standard", requiresReview: false,
			page, imageRegion: region, imageSource: "manual", teacherAnalysis: "pending", teacherCollectedAt: new Date().toISOString(),
		};
		saveTeacherItems(store, exam, [...exam.items, item]);
		return reply.code(201).send({ item });
	});

	app.put<{ Params: { id: string; itemId: string } }>("/api/teacher-papers/:id/items/:itemId/analysis", async (request, reply) => {
		auth.requireRole(request);
		const { reanalyze } = parse(analysisRequestSchema, request.body ?? {});
		const exam = requireTeacherExam(store, request.params.id);
		const { item, page, region } = requireTeacherItem(exam, parse(z.uuid(), request.params.itemId));
		if (item.teacherAnalysis === "complete" && !reanalyze) return { item };
		const tutor = getTutor();
		if (!tutor.visionAvailable || !tutor.analyzeTeacherQuestion) {
			throw new HttpError(503, "请在模型设置中启用支持图片的模型，再分析这道已收录的错题。");
		}
		const key = `${exam.id}:${item.id}`;
		if (inFlight.has(key)) throw new HttpError(429, "这道错题正在分析，请稍后查看。");
		const disconnected = new AbortController();
		const abort = () => disconnected.abort();
		reply.raw.once("close", abort);
		inFlight.add(key);
		try {
			const data = (await readQuestionDetail(exam, page, region, attachmentsDir, disconnected.signal)).toString("base64");
			const analysisTimeoutMs = (tutor.gradingRequestBudgetMs ?? defaultGradingRequestBudgetMs) + 20_000;
			const deadline = AbortSignal.timeout(analysisTimeoutMs);
			const signal = AbortSignal.any([disconnected.signal, deadline]);
			let analysis: TeacherQuestionAnalysis;
			try {
				analysis = await tutor.analyzeTeacherQuestion({ subject: exam.subject, image: { type: "image", mimeType: "image/jpeg", data } }, signal);
				signal.throwIfAborted();
			} catch (error) {
				if (disconnected.signal.aborted) throw new HttpError(408, "错题分析请求已中断，截图已保留。");
				if (deadline.aborted) throw new HttpError(504, "错题分析超时，截图已保留，可稍后重试。");
				if (error instanceof TutorError) throw new HttpError(502, error.message);
				request.log.warn({ reason: error instanceof Error ? error.name : "provider" }, "Teacher question analysis failed");
				throw new HttpError(502, "暂时无法分析错题，截图已保留，可稍后重试。");
			}
			if (!analysis.prompt.trim()) throw new HttpError(422, "暂时无法辨认题干，截图已保留。可调整框选范围后重试。");
			const latest = requireTeacherExam(store, exam.id);
			const { item: current, page: currentPage, region: currentRegion } = requireTeacherItem(latest, item.id);
			if (currentPage !== page || !sameRegion(region, currentRegion)) {
				throw new HttpError(409, "框选范围有变化，请刷新后重新分析。");
			}
			if (current.teacherAnalysis === "complete" && !reanalyze) return { item: current };
			const { number, prompt, response, correction, answerSeparation, answerVerdict, feedback, errorCause, causeCategory, questionType,
				skillId, difficulty, learningAdvice, correctionVerdict, correctionFeedback, problemIssue } = analysis;
			const processIssue = analysis.processIssue ?? groundProcessIssue(current.processIssue, response);
			const updated: ExamItem = { ...current, number: number || current.number, prompt, response, feedback, errorCause,
				correction, answerSeparation, answerVerdict, processIssue, learningAdvice, correctionVerdict, correctionFeedback, problemIssue,
				causeCategory, questionType, skillId, difficulty, teacherAnalysis: "complete" };
			saveTeacherItems(store, latest, latest.items.map((entry) => entry.id === current.id ? updated : entry));
			return { item: updated };
		} finally {
			reply.raw.off("close", abort);
			inFlight.delete(key);
		}
	});
}

function requireTeacherExam(store: Store, id: string): Exam {
	const exam = requireExam(store, id);
	if (exam.source !== "teacher") throw new HttpError(404, "找不到老师已批改的原卷。");
	return exam;
}

function requireTeacherItem(exam: Exam, id: string) {
	const item = exam.items.find((entry) => entry.id === id && entry.teacherAnalysis
		&& (isExamMistake(entry) || !entry.ignored && entry.problemIssue));
	if (!item || item.page === null || !item.imageRegion) throw new HttpError(404, "找不到这道已框选的错题。");
	return { item, page: item.page, region: item.imageRegion };
}

function saveTeacherItems(store: Store, exam: Exam, items: ExamItem[]): void {
	if (!store.saveGrade(exam, { status: "published", referenceText: exam.referenceText, items,
		obtained: exam.obtained, possible: exam.possible })) {
		throw new HttpError(409, "原卷已更新，请刷新后重试。");
	}
}

function sameRegion(region: QuestionRegion, current: QuestionRegion | undefined): boolean {
	return region.x === current?.x && region.y === current.y && region.width === current.width && region.height === current.height;
}
