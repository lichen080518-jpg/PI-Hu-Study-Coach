// Syncs the checked-in iOS project without changing signing or requiring a platform rebuild.
import { spawnSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
for (const args of [
	["node_modules/vite/bin/vite.js", "build", "--config", "vite.config.js"],
	["node_modules/@capacitor/cli/bin/capacitor", "sync", "ios"],
]) {
	const result = spawnSync(process.execPath, args, { cwd: root, stdio: "inherit" });
	if (result.status !== 0) process.exit(result.status ?? 1);
}
// Capacitor's SPM generator reads only the iOS major version; the shared UI needs WebKit 17.4 APIs.
const packageFile = new URL("../ios/App/CapApp-SPM/Package.swift", import.meta.url);
const generated = await readFile(packageFile, "utf8");
if (!/platforms: \[\.iOS\([^\n]+\)\],/.test(generated)) throw new Error("无法识别 Capacitor 生成的 iOS 版本声明。");
await writeFile(packageFile, generated.replace(/platforms: \[\.iOS\([^\n]+\)\],/, 'platforms: [.iOS("17.4")],'));
console.log("iOS project synced. Open it with npm run open:ios on a Mac to configure signing and build.");
