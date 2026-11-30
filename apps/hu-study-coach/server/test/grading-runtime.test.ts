import { strict as assert } from "node:assert";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { ReadableStream, type ReadableStreamDefaultController } from "node:stream/web";
import { after, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import undici from "undici";
import { createTutor } from "../src/ai.ts";
import type { GradingRequestLog } from "../src/grading-timeouts.ts";

// Fake responses own no sockets; keep Node alive for the production watchdog's unref timers.
const testLifetime = setInterval(() => {}, 1_000);
after(() => clearInterval(testLifetime));

const analysis = {
	number: "1", prompt: "解方程 2x=6。", promptReadable: true, response: "x=2", correction: "",
	answerSeparation: "clear", answerState: "present", teacherNote: "", causeEvidence: "x=2",
	feedback: "把答案代回原式核对。", errorCause: "除法计算错误", causeCategory: "calculation",
	questionType: "calculation", skillId: "math.linear-equation", difficulty: "standard", answerVerdict: "incorrect",
	processIssue: null, learningAdvice: null, correctionVerdict: null, correctionFeedback: null,
	problemIssue: null, problemEvidence: null,
};
const image = { type: "image" as const, mimeType: "image/png",
	data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jr1cAAAAASUVORK5CYII=" };

function configuredTutor(events: GradingRequestLog[], limits = { first: 500, idle: 250, maximum: 2_500 },
	onEvent?: (event: GradingRequestLog) => void) {
	return createTutor({
		TUTOR_MODEL: "test-image", TUTOR_MODEL_BASE_URL: "http://127.0.0.1:1/v1", TUTOR_MODEL_VISION: "1",
		TUTOR_MODEL_STRUCTURED_GRADING: "1", TUTOR_GRADING_FIRST_RESPONSE_MINUTES: String(limits.first / 60_000),
		TUTOR_GRADING_IDLE_MINUTES: String(limits.idle / 60_000), TUTOR_GRADING_MAX_REQUEST_MINUTES: String(limits.maximum / 60_000),
	}, { onGradingEvent(event) { events.push(event); onEvent?.(event); } });
}

function streamedResponse() {
	// ReadableStream invokes start synchronously, before the response can be consumed.
	let controller!: ReadableStreamDefaultController<Uint8Array>;
	let cancelled = 0;
	let closed = false;
	const body = new ReadableStream<Uint8Array>({
		start(value) { controller = value; },
		cancel() { cancelled++; closed = true; },
	});
	return {
		response: new undici.Response(body, { headers: { "Content-Type": "text/event-stream" } }),
		get cancelled() { return cancelled; },
		write(text: string) { if (!closed) controller.enqueue(new TextEncoder().encode(text)); },
		close() { if (!closed) { closed = true; controller.close(); } },
	};
}

function contentFrame(content: string): string {
	return `data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason: null }] })}\n\n`;
}

const finalFrame = `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`;

test("headers without response data time out, cancel the stream, and retry once", { timeout: 10_000 }, async (context) => {
	const events: GradingRequestLog[] = [];
	const silent = streamedResponse();
	let calls = 0;
	context.mock.method(undici, "fetch", async () => {
		calls++;
		if (calls === 1) return silent.response;
		const success = streamedResponse();
		success.write(contentFrame(JSON.stringify(analysis)) + finalFrame);
		success.close();
		return success.response;
	});
	const tutor = configuredTutor(events);
	assert.ok(tutor.analyzeTeacherQuestion);
	const result = await tutor.analyzeTeacherQuestion({ subject: "math", image }, new AbortController().signal);
	assert.equal(result.answerVerdict, "incorrect");
	assert.equal(calls, 2);
	assert.equal(silent.cancelled, 1);
	const timedOut = events.find(({ event }) => event === "timed-out");
	assert.equal(timedOut?.reason, "first-response");
	assert.equal(timedOut?.attempt, 1);
	assert.equal(timedOut?.providerStatus, 200);
	assert.equal(timedOut?.networkChunks, 0);
	assert.equal(timedOut?.modelEvents, 0);
	assert.equal(events.filter(({ event }) => event === "retrying").length, 1);
	assert.equal(events.at(-1)?.event, "completed");
	assert.equal(events.at(-1)?.attempt, 2);
	assert.equal(new Set(events.map(({ requestId }) => requestId)).size, 1);
});

test("external cancellation aborts the response stream without a retry", { timeout: 10_000 }, async (context) => {
	const events: GradingRequestLog[] = [];
	const silent = streamedResponse();
	const fetched = Promise.withResolvers<void>();
	let calls = 0;
	context.mock.method(undici, "fetch", async () => {
		calls++;
		fetched.resolve();
		return silent.response;
	});
	const tutor = configuredTutor(events);
	assert.ok(tutor.analyzeTeacherQuestion);
	const controller = new AbortController();
	const result = tutor.analyzeTeacherQuestion({ subject: "math", image }, controller.signal);
	await fetched.promise;
	controller.abort();
	await assert.rejects(result, { name: "AbortError" });
	await delay(0);
	assert.equal(calls, 1);
	assert.equal(silent.cancelled, 1);
	assert.ok(events.some(({ event }) => event === "failed"));
	assert.ok(events.every(({ event }) => event !== "retrying" && event !== "timed-out"));
});

test("equal first-response and maximum limits expire without an automatic retry", { timeout: 10_000 }, async (context) => {
	const events: GradingRequestLog[] = [];
	const silent = streamedResponse();
	let calls = 0;
	context.mock.method(undici, "fetch", async () => { calls++; return silent.response; });
	const tutor = configuredTutor(events, { first: 500, idle: 250, maximum: 500 });
	assert.ok(tutor.analyzeTeacherQuestion);
	await assert.rejects(tutor.analyzeTeacherQuestion({ subject: "math", image }, new AbortController().signal), /安全时限/u);
	assert.equal(calls, 1);
	assert.equal(silent.cancelled, 1);
	assert.equal(events.find(({ event }) => event === "timed-out")?.reason, "maximum-duration");
	assert.ok(events.every(({ event }) => event !== "retrying"));
});

test("external cancellation during the retry delay prevents another provider call", { timeout: 10_000 }, async (context) => {
	const events: GradingRequestLog[] = [];
	const silent = streamedResponse();
	const controller = new AbortController();
	let calls = 0;
	let cancellationTimer: ReturnType<typeof setTimeout> | undefined;
	context.mock.method(undici, "fetch", async () => { calls++; return silent.response; });
	const tutor = configuredTutor(events, undefined, ({ event }) => {
		if (event === "retrying") cancellationTimer = setTimeout(() => controller.abort(), 100);
	});
	assert.ok(tutor.analyzeTeacherQuestion);
	try {
		await assert.rejects(tutor.analyzeTeacherQuestion({ subject: "math", image }, controller.signal), { name: "AbortError" });
		assert.equal(calls, 1);
		assert.equal(silent.cancelled, 1);
		assert.equal(events.filter(({ event }) => event === "started").length, 1);
		assert.equal(events.filter(({ event }) => event === "retrying").length, 1);
	} finally {
		clearTimeout(cancellationTimer);
	}
});

test("a second silent response stops after the single automatic retry", { timeout: 10_000 }, async (context) => {
	const events: GradingRequestLog[] = [];
	const streams: ReturnType<typeof streamedResponse>[] = [];
	context.mock.method(undici, "fetch", async () => {
		const stream = streamedResponse();
		streams.push(stream);
		return stream.response;
	});
	const tutor = configuredTutor(events);
	assert.ok(tutor.analyzeTeacherQuestion);
	await assert.rejects(tutor.analyzeTeacherQuestion({ subject: "math", image }, new AbortController().signal), /仍未收到响应数据/u);
	assert.equal(streams.length, 2);
	assert.ok(streams.every(({ cancelled }) => cancelled === 1));
	assert.equal(events.filter(({ event }) => event === "retrying").length, 1);
	assert.deepEqual(events.filter(({ event }) => event === "timed-out").map(({ attempt }) => attempt), [1, 2]);
});

test("SSE comments renew inactivity but cannot extend the absolute request limit", { timeout: 10_000 }, async (context) => {
	const events: GradingRequestLog[] = [];
	const stream = streamedResponse();
	let calls = 0;
	context.mock.method(undici, "fetch", async () => { calls++; return stream.response; });
	const tutor = configuredTutor(events, { first: 500, idle: 250, maximum: 900 });
	assert.ok(tutor.analyzeTeacherQuestion);
	const interval = setInterval(() => stream.write(": keepalive\n\n"), 80);
	try {
		await assert.rejects(tutor.analyzeTeacherQuestion({ subject: "math", image }, new AbortController().signal), /安全时限/u);
		assert.equal(calls, 1);
		assert.equal(stream.cancelled, 1);
		const timedOut = events.find(({ event }) => event === "timed-out");
		assert.equal(timedOut?.reason, "maximum-duration");
		assert.ok((timedOut?.networkChunks ?? 0) >= 3);
		assert.equal(timedOut?.modelEvents, 0);
		assert.ok(events.every(({ event }) => event !== "retrying"));
	} finally {
		clearInterval(interval);
		stream.close();
	}
});

test("fragmented JSON with regular data completes beyond the first-response grace", { timeout: 10_000 }, async (context) => {
	const events: GradingRequestLog[] = [];
	const stream = streamedResponse();
	const json = JSON.stringify(analysis);
	const fragments = json.match(/.{1,100}/gu) ?? [];
	let calls = 0;
	context.mock.method(undici, "fetch", async () => { calls++; return stream.response; });
	const tutor = configuredTutor(events, { first: 400, idle: 250, maximum: 3_000 });
	assert.ok(tutor.analyzeTeacherQuestion);
	let next = 0;
	const interval = setInterval(() => {
		if (next < fragments.length) stream.write(contentFrame(fragments[next++]));
		else { stream.write(finalFrame); stream.close(); clearInterval(interval); }
	}, 100);
	try {
		const result = await tutor.analyzeTeacherQuestion({ subject: "math", image }, new AbortController().signal);
		assert.equal(result.answerVerdict, "incorrect");
		assert.equal(result.response, "x=2");
		assert.equal(calls, 1);
		assert.equal(stream.cancelled, 0);
		const completed = events.at(-1);
		assert.equal(completed?.event, "completed");
		assert.ok((completed?.elapsedMs ?? 0) >= 400);
		assert.ok((completed?.networkChunks ?? 0) >= fragments.length);
		assert.ok((completed?.modelEvents ?? 0) >= fragments.length);
		assert.ok((completed?.lastModelActivityMs ?? 0) > (completed?.firstModelActivityMs ?? 0));
		assert.ok(events.every(({ event }) => event !== "timed-out" && event !== "retrying"));
	} finally {
		clearInterval(interval);
		stream.close();
	}
});

test("the real loopback transport cancels a stalled SSE response before retrying", { timeout: 10_000 }, async () => {
	const events: GradingRequestLog[] = [];
	let calls = 0;
	let closed = 0;
	const server = createServer((request, response) => {
		calls++;
		request.resume();
		response.on("close", () => { closed++; });
		response.writeHead(200, { "Content-Type": "text/event-stream" });
		if (calls === 1) response.write(": received\n\n");
		else response.end(contentFrame(JSON.stringify(analysis)) + finalFrame);
	});
	const originalNoProxy = process.env.NO_PROXY;
	const originalLowerNoProxy = process.env.no_proxy;
	process.env.NO_PROXY = "127.0.0.1";
	process.env.no_proxy = "127.0.0.1";
	try {
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		// Listening on a numeric TCP port guarantees the AddressInfo branch of server.address().
		const address = server.address() as AddressInfo;
		const tutor = createTutor({
			TUTOR_MODEL: "test-image", TUTOR_MODEL_BASE_URL: `http://127.0.0.1:${address.port}/v1`,
			TUTOR_MODEL_VISION: "1", TUTOR_MODEL_STRUCTURED_GRADING: "1",
			TUTOR_GRADING_FIRST_RESPONSE_MINUTES: String(500 / 60_000),
			TUTOR_GRADING_IDLE_MINUTES: String(250 / 60_000), TUTOR_GRADING_MAX_REQUEST_MINUTES: String(2_500 / 60_000),
		}, { onGradingEvent: (event) => events.push(event) });
		assert.ok(tutor.analyzeTeacherQuestion);
		const result = await tutor.analyzeTeacherQuestion({ subject: "math", image }, new AbortController().signal);
		assert.equal(result.answerVerdict, "incorrect");
		assert.equal(calls, 2);
		for (let wait = 0; wait < 20 && closed < 2; wait++) await delay(10);
		assert.equal(closed, 2);
		const timedOut = events.find(({ event }) => event === "timed-out");
		assert.equal(timedOut?.reason, "idle");
		assert.equal(timedOut?.providerStatus, 200);
		assert.equal(timedOut?.networkChunks, 1);
		assert.equal(timedOut?.modelEvents, 0);
		assert.equal(events.filter(({ event }) => event === "retrying").length, 1);
		assert.equal(events.at(-1)?.event, "completed");
		assert.equal(events.at(-1)?.attempt, 2);
	} finally {
		if (originalNoProxy === undefined) delete process.env.NO_PROXY;
		else process.env.NO_PROXY = originalNoProxy;
		if (originalLowerNoProxy === undefined) delete process.env.no_proxy;
		else process.env.no_proxy = originalLowerNoProxy;
		server.closeAllConnections();
		await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
	}
});
