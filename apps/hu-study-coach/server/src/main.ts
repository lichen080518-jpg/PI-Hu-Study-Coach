import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { buildApp } from "./app.ts";
import { readGradingTimeouts } from "./grading-timeouts.ts";

const port = Number(process.env.TUTOR_PORT || "8787");
if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error("TUTOR_PORT 需为 1 至 65535 的整数。");
const sourceDirectory = new URL("./", import.meta.url);
const sourceFiles = (await readdir(sourceDirectory)).filter((name) => name.endsWith(".ts")).sort();
const sourceHash = createHash("sha256");
for (const name of sourceFiles) {
	sourceHash.update(name).update("\0").update(await readFile(new URL(name, sourceDirectory))).update("\0");
}
const runtimeInfo = {
	pid: process.pid, startedAt: new Date().toISOString(), sourceDirectory: fileURLToPath(sourceDirectory),
	sourceHash: sourceHash.digest("hex"), gradingTimeouts: readGradingTimeouts(process.env),
};
const app = await buildApp();

try {
	await app.listen({ host: "127.0.0.1", port });
	app.log.info(runtimeInfo, "Server runtime");
} catch (error) {
	await app.close();
	throw error;
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
	process.once(signal, () => { void app.close().catch(() => { process.exitCode = 1; }); });
}
