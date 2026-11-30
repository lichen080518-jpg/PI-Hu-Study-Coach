import { strict as assert } from "node:assert";
import { test, type TestContext } from "node:test";
import { createGradingWatchdog, readGradingTimeouts } from "../src/grading-timeouts.ts";

const minute = 60_000;

function mockClock(context: TestContext): void {
	context.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
	context.mock.method(performance, "now", () => Date.now());
}

test("grading timeout configuration validates the limits together", () => {
	assert.deepEqual(readGradingTimeouts({}), {
		firstResponseMs: 20 * minute,
		idleMs: 10 * minute,
		maxDurationMs: 60 * minute,
	});
	assert.deepEqual(readGradingTimeouts({
		TUTOR_GRADING_FIRST_RESPONSE_MINUTES: "30",
		TUTOR_GRADING_IDLE_MINUTES: "15",
		TUTOR_GRADING_MAX_REQUEST_MINUTES: "90",
	}), {
		firstResponseMs: 30 * minute,
		idleMs: 15 * minute,
		maxDurationMs: 90 * minute,
	});
	assert.deepEqual(readGradingTimeouts({
		TUTOR_GRADING_FIRST_RESPONSE_MINUTES: "0.00101",
		TUTOR_GRADING_IDLE_MINUTES: "0.000001",
		TUTOR_GRADING_MAX_REQUEST_MINUTES: "0.00202",
	}), { firstResponseMs: 61, idleMs: 1, maxDurationMs: 122 });
	for (const value of ["0", "-1", "Infinity", "not-a-number", "721"]) {
		assert.throws(() => readGradingTimeouts({ TUTOR_GRADING_FIRST_RESPONSE_MINUTES: value }));
	}
	assert.throws(() => readGradingTimeouts({
		TUTOR_GRADING_FIRST_RESPONSE_MINUTES: "30", TUTOR_GRADING_MAX_REQUEST_MINUTES: "25",
	}));
	assert.throws(() => readGradingTimeouts({
		TUTOR_GRADING_IDLE_MINUTES: "70",
	}));
});

test("a silent grading request receives the full first-response allowance", (context) => {
	mockClock(context);
	const watchdog = createGradingWatchdog(readGradingTimeouts({}));
	try {
		context.mock.timers.tick(20 * minute - 1);
		assert.equal(watchdog.signal.aborted, false);
		context.mock.timers.tick(1);
		assert.equal(watchdog.signal.aborted, true);
		assert.equal(watchdog.snapshot().reason, "first-response");
		assert.equal(watchdog.snapshot().activityCount, 0);
		assert.equal(watchdog.snapshot().elapsedMs, 20 * minute);
	} finally {
		watchdog.dispose();
	}
});

test("equal first-response and maximum limits classify the absolute safety timeout", (context) => {
	mockClock(context);
	const watchdog = createGradingWatchdog({ firstResponseMs: 1_000, idleMs: 500, maxDurationMs: 1_000 });
	try {
		context.mock.timers.tick(1_000);
		assert.equal(watchdog.signal.aborted, true);
		assert.equal(watchdog.snapshot().reason, "maximum-duration");
	} finally {
		watchdog.dispose();
	}
});

test("continued grading activity renews idle time beyond the former six-minute limit", (context) => {
	mockClock(context);
	const watchdog = createGradingWatchdog(readGradingTimeouts({}));
	try {
		context.mock.timers.tick(minute);
		watchdog.activity();
		for (let progress = 0; progress < 4; progress++) {
			context.mock.timers.tick(9 * minute);
			assert.equal(watchdog.signal.aborted, false);
			watchdog.activity();
		}
		context.mock.timers.tick(10 * minute - 1);
		assert.equal(watchdog.signal.aborted, false);
		assert.equal(watchdog.snapshot().firstActivityMs, minute);
		assert.equal(watchdog.snapshot().lastActivityMs, 37 * minute);
		assert.equal(watchdog.snapshot().activityCount, 5);
		context.mock.timers.tick(1);
		assert.equal(watchdog.signal.aborted, true);
		assert.equal(watchdog.snapshot().reason, "idle");
	} finally {
		watchdog.dispose();
	}
});

test("an early stream prelude preserves the original first-response grace period", (context) => {
	mockClock(context);
	const watchdog = createGradingWatchdog(readGradingTimeouts({}));
	try {
		context.mock.timers.tick(1_000);
		watchdog.activity();
		context.mock.timers.tick(10 * minute);
		assert.equal(watchdog.signal.aborted, false);
		context.mock.timers.tick(10 * minute - 1_001);
		assert.equal(watchdog.signal.aborted, false);
		context.mock.timers.tick(1);
		assert.equal(watchdog.signal.aborted, true);
		assert.equal(watchdog.snapshot().reason, "idle");
	} finally {
		watchdog.dispose();
	}
});

test("keepalive activity cannot extend the absolute grading safety limit", (context) => {
	mockClock(context);
	const watchdog = createGradingWatchdog(readGradingTimeouts({}));
	try {
		watchdog.activity();
		for (let progress = 0; progress < 6; progress++) {
			context.mock.timers.tick(9 * minute);
			assert.equal(watchdog.signal.aborted, false);
			watchdog.activity();
		}
		context.mock.timers.tick(6 * minute);
		assert.equal(watchdog.signal.aborted, true);
		assert.equal(watchdog.snapshot().reason, "maximum-duration");
		assert.equal(watchdog.snapshot().firstActivityMs, 0);
	} finally {
		watchdog.dispose();
	}
});

test("disposing a request clears its timeout callbacks and ignores late activity", (context) => {
	mockClock(context);
	const watchdog = createGradingWatchdog(readGradingTimeouts({}));
	watchdog.activity();
	watchdog.dispose();
	watchdog.activity();
	context.mock.timers.tick(24 * 60 * minute);
	assert.equal(watchdog.signal.aborted, false);
	assert.equal(watchdog.snapshot().reason, undefined);
	watchdog.dispose();
});

test("separate requests own independent idle clocks", (context) => {
	mockClock(context);
	const limits = { firstResponseMs: 1_000, idleMs: 1_000, maxDurationMs: 5_000 };
	const active = createGradingWatchdog(limits);
	const silent = createGradingWatchdog(limits);
	try {
		context.mock.timers.tick(500);
		active.activity();
		context.mock.timers.tick(500);
		assert.equal(active.signal.aborted, false);
		assert.equal(silent.signal.aborted, true);
		assert.equal(silent.snapshot().reason, "first-response");
		context.mock.timers.tick(500);
		assert.equal(active.signal.aborted, true);
		assert.equal(active.snapshot().reason, "idle");
	} finally {
		active.dispose();
		silent.dispose();
	}
});
