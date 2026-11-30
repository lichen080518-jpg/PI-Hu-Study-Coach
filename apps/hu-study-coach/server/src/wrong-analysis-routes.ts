import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Tutor } from "./ai.ts";
import type { Verdict, WrongAnalysis } from "./contracts.ts";
import { isExamMistake } from "./exam-results.ts";
import { HttpError, parse } from "./http.ts";
import type { Security } from "./security.ts";
import type { Store } from "./store.ts";
import { TutorError } from "./tutor-error.ts";
import type { WrongAnswerInput } from "./wrong-answer-analysis.ts";

const referenceSchema = z.discriminatedUnion("source", [
	z.strictObject({ source: z.literal("exam"), sourceId: z.uuid(), itemId: z.uuid() }),
	z.strictObject({ source: z.literal("worksheet"), sourceId: z.uuid(),
		itemId: z.union([z.uuid(), z.string().regex(/^[a-f0-9]{64}$/iu)]) }),
]);

type WrongReference = z.infer<typeof referenceSchema>;

interface WrongTarget {
	input: WrongAnswerInput;
	score: number | null;
	maxScore: number | null;
	storedVerdict?: Verdict;
	previous?: WrongAnalysis;
	save: (analysis: WrongAnalysis) => boolean;
}

/** Reanalyzes one existing wrong answer without changing its grade or original response. */
export function registerWrongAnalysisRoutes(app: FastifyInstance, store: Store, auth: Security, getTutor: () => Tutor): void {
	const inFlight = new Set<string>();
	app.post("/api/wrong-answers/analysis", async (request, reply) => {
		auth.requireRole(request);
		const reference = parse(referenceSchema, request.body);
		const target = findWrongAnswer(store, reference);
		if (!target) throw new HttpError(404, "找不到可重新分析的错题。");
		const tutor = getTutor();
		if (!tutor.available || !tutor.analyzeWrongAnswer) throw new HttpError(503, "请先配置模型，再重新分析错题。");

		const key = `${reference.source}:${reference.sourceId}:${reference.itemId}`;
		if (inFlight.has(key)) throw new HttpError(429, "这道错题正在分析，请稍后查看。");
		const disconnected = new AbortController();
		const abort = () => disconnected.abort();
		reply.raw.once("close", abort);
		inFlight.add(key);
		try {
			const deadline = AbortSignal.timeout(200_000);
			const signal = AbortSignal.any([disconnected.signal, deadline]);
			let analysis: WrongAnalysis;
			try {
				const updated = await tutor.analyzeWrongAnswer(target.input, signal);
				signal.throwIfAborted();
				const processIssue = updated.processIssue ?? target.input.processIssue;
				analysis = processIssue ? { ...updated, processIssue } : updated;
			} catch (error) {
				if (disconnected.signal.aborted) throw new HttpError(408, "错题分析请求已中断，可重新发起。");
				if (deadline.aborted) throw new HttpError(504, "错题分析超时，可稍后重试。");
				if (error instanceof TutorError) throw new HttpError(502, error.message);
				request.log.warn({ reason: error instanceof Error ? error.name : "provider" }, "Wrong answer analysis failed");
				throw new HttpError(502, "暂时无法分析错题，可稍后重试。");
			}
			// Merge into the latest snapshot so analyses of other questions can succeed concurrently.
			const current = findWrongAnswer(store, reference);
			if (!current || current.score !== target.score || current.maxScore !== target.maxScore
				|| current.storedVerdict !== target.storedVerdict
				|| JSON.stringify(current.input) !== JSON.stringify(target.input)
				|| JSON.stringify(current.previous) !== JSON.stringify(target.previous) || !current.save(analysis)) {
				throw new HttpError(409, "错题记录有变化，请刷新后重新分析。");
			}
			return { analysis };
		} finally {
			reply.raw.off("close", abort);
			inFlight.delete(key);
		}
	});
}

function findWrongAnswer(store: Store, { source, sourceId, itemId }: WrongReference): WrongTarget | undefined {
	if (source === "exam") {
		const exam = store.getExam(sourceId);
		if (!exam?.hasPublishedResult || exam.source === "teacher") return undefined;
		const item = exam.items.find((entry) => entry.id === itemId && isExamMistake(entry));
		if (!item) return undefined;
		if (exam.status === "queued" || exam.status === "processing") {
			throw new HttpError(409, "试卷正在重新批改，请在批改结束后分析错题。");
		}
		const { prompt, response, referenceAnswer, rubric, feedback, score, maxScore, verdict, answerVerdict, processIssue, wrongAnalysis,
			correction, answerSeparation } = item;
		// Older marking results could mark an invalid step as incorrect even with a correct final answer.
		const finalVerdict = answerVerdict ?? (verdict === "correct" ? verdict : undefined);
		return { input: { subject: exam.subject, prompt, response, referenceAnswer, rubric, feedback, verdict: finalVerdict, processIssue,
			correction, answerSeparation },
			score, maxScore, storedVerdict: verdict, previous: wrongAnalysis, save: (analysis) => store.saveExamWrongAnalysis(exam, itemId, analysis) };
	}

	const record = store.getWorksheet(sourceId);
	if (!record?.attempt) return undefined;
	const { worksheet, attempt } = record;
	const question = worksheet.questions.find(({ id }) => id === itemId);
	const item = attempt.items.find(({ questionId }) => questionId === itemId);
	if (!question || !item || item.score === null) return undefined;
	const processIssue = item.wrongAnalysis?.processIssue;
	if (item.score >= question.maxScore && !processIssue) return undefined;
	const verdict = question.responseType === "exact" ? (item.score >= question.maxScore ? "correct" : "incorrect") : undefined;
	const referenceAnswer = question.acceptedAnswers.join(" / ") || question.solution;
	return { input: { subject: worksheet.subject, prompt: question.prompt, response: item.response,
		referenceAnswer, rubric: question.rubric, feedback: item.feedback, verdict, processIssue }, score: item.score, maxScore: question.maxScore,
		previous: item.wrongAnalysis, save: (analysis) => store.updateAttempt(sourceId, attempt, {
			...attempt, items: attempt.items.map((entry) => entry.questionId === itemId ? { ...entry, wrongAnalysis: analysis } : entry),
		}) };
}
