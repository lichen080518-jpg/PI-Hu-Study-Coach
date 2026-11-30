// Tracks image-model inactivity separately from the maximum duration of one request.

export interface GradingTimeouts {
	firstResponseMs: number;
	idleMs: number;
	maxDurationMs: number;
}

export type GradingTimeoutReason = "first-response" | "idle" | "maximum-duration";

export interface GradingRequestSnapshot {
	elapsedMs: number;
	firstActivityMs?: number;
	lastActivityMs?: number;
	activityCount: number;
	reason?: GradingTimeoutReason;
}

export interface GradingWatchdog {
	signal: AbortSignal;
	activity(): void;
	snapshot(): GradingRequestSnapshot;
	dispose(): void;
}

export interface GradingRequestLog {
	event: "started" | "first-activity" | "progress" | "completed" | "timed-out" | "retrying" | "failed";
	requestId: string;
	modelId: string;
	provider: string;
	reasoningLevel?: string;
	examId?: string;
	phase: "recognition" | "verification" | "teacher-question";
	page?: number;
	attempt: number;
	elapsedMs: number;
	firstActivityMs?: number;
	lastActivityMs?: number;
	activityCount: number;
	networkChunks: number;
	modelEvents: number;
	firstModelActivityMs?: number;
	lastModelActivityMs?: number;
	reason?: GradingTimeoutReason;
	providerStatus?: number;
	errorName?: string;
}

/** Reads image-model wait limits at the environment configuration boundary. */
export function readGradingTimeouts(env: NodeJS.ProcessEnv): GradingTimeouts {
	const minute = 60_000;
	const read = (name: string, fallback: number): number => {
		const configured = env[name]?.trim();
		if (!configured) return fallback * minute;
		const minutes = Number(configured);
		if (!Number.isFinite(minutes) || minutes <= 0 || minutes > 720) {
			throw new Error(`${name} 须为大于 0 且不超过 720 的分钟数。`);
		}
		return Math.ceil(minutes * minute);
	};
	const firstResponseMs = read("TUTOR_GRADING_FIRST_RESPONSE_MINUTES", 20);
	const idleMs = read("TUTOR_GRADING_IDLE_MINUTES", 10);
	const maxDurationMs = read("TUTOR_GRADING_MAX_REQUEST_MINUTES", 60);
	if (firstResponseMs > maxDurationMs || idleMs > maxDurationMs) {
		throw new Error("批改首次响应和空闲等待时限均不能超过单次请求最长时限。");
	}
	return { firstResponseMs, idleMs, maxDurationMs };
}

/** Extends image processing while data arrives and releases every timer when disposed. */
export function createGradingWatchdog(timeouts: GradingTimeouts): GradingWatchdog {
	const controller = new AbortController();
	const startedAt = performance.now();
	let firstActivityMs: number | undefined;
	let lastActivityMs: number | undefined;
	let activityCount = 0;
	let reason: GradingTimeoutReason | undefined;
	let disposed = false;
	const expire = (cause: GradingTimeoutReason): void => {
		if (disposed || controller.signal.aborted) return;
		reason = performance.now() - startedAt >= timeouts.maxDurationMs ? "maximum-duration" : cause;
		clearTimeout(waitTimer);
		clearTimeout(maxTimer);
		controller.abort();
	};
	const maxTimer = setTimeout(() => expire("maximum-duration"), timeouts.maxDurationMs);
	let waitTimer = setTimeout(() => expire("first-response"), timeouts.firstResponseMs);
	waitTimer.unref();
	maxTimer.unref();
	return {
		signal: controller.signal,
		activity(): void {
			if (disposed || controller.signal.aborted) return;
			const elapsed = performance.now() - startedAt;
			firstActivityMs ??= elapsed;
			lastActivityMs = elapsed;
			activityCount++;
			clearTimeout(waitTimer);
			const waitMs = Math.max(timeouts.idleMs, timeouts.firstResponseMs - elapsed);
			waitTimer = setTimeout(() => expire("idle"), waitMs);
			waitTimer.unref();
		},
		snapshot() {
			return { elapsedMs: performance.now() - startedAt, firstActivityMs, lastActivityMs, activityCount, reason };
		},
		dispose(): void {
			disposed = true;
			clearTimeout(waitTimer);
			clearTimeout(maxTimer);
		},
	};
}
