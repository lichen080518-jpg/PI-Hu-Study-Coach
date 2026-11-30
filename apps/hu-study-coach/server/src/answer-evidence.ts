import type { ProcessIssue } from "./contracts.ts";

const annotationLabel = /(?:蓝笔\s*(?:订正|更正)|(?:^|[\r\n；;（(])\s*(?:订正|更正|教师批注|老师批注))\s*[:：]/u;
const finalAnswerLabel = /^(?:答(?:案)?|最终答案|(?:最终)?结果):/u;
const scalarOrChoice = /^(?:[a-d]|(?:\p{L}[\p{L}\d]*=)?[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:\/[+-]?\d+|%|\p{L}{1,4})?)$/u;

/** Returns the original answer before any explicitly labelled correction or annotation. */
export function originalWork(transcript: string): string {
	return transcript.split(annotationLabel, 1)[0].trim();
}

/** Keeps a process issue only when its quoted step appears in the original answer. */
export function groundProcessIssue(issue: ProcessIssue | null | undefined, response: string): ProcessIssue | undefined {
	if (!issue) return undefined;
	const step = normalizeWork(issue.step);
	// A bare value or option does not show the operation or reasoning that produced it.
	return /[\p{L}\d]/u.test(step) && !scalarOrChoice.test(step.replace(finalAnswerLabel, "").replace(/[。.!]+$/u, ""))
		&& normalizeWork(originalWork(response)).includes(step) ? issue : undefined;
}

function normalizeWork(text: string): string {
	// Compatibility normalization would turn an exponent such as ² into the digit 2.
	return text.normalize("NFC").replace(/[Ａ-Ｚａ-ｚ０-９＋－＊／（）＝．：]/gu, (value) => value.normalize("NFKC"))
		.replace(/\s+/gu, "").replaceAll("−", "-").replaceAll("’", "'").toLowerCase();
}
