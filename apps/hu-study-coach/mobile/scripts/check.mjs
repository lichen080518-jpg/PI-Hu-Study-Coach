// Checks mobile entry points and the production native transport configuration.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile, readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const mobileRoot = new URL("../", import.meta.url);
for (const folder of ["src/", "scripts/", "shell/", "test/", "../client/"]) {
	const directory = new URL(folder, mobileRoot);
	for (const file of await readdir(directory)) {
		if (!/\.(?:mjs|js)$/.test(file)) continue;
		const result = spawnSync(process.execPath, ["--check", fileURLToPath(new URL(file, directory))], { stdio: "inherit" });
		assert.equal(result.status, 0, `${folder}${file} syntax check failed`);
	}
}
const config = JSON.parse(await readFile(new URL("capacitor.config.json", mobileRoot), "utf8"));
assert.equal(config.appId, "cn.huxueban.coach");
assert.equal(config.webDir, "dist");
assert.equal(config.android.minWebViewVersion, 119);
assert.equal(config.server, undefined, "The native shell must choose its validated server at runtime");
assert.equal(config.appendUserAgent, "HuStudyShell/1");
assert.notEqual(config.plugins?.CapacitorHttp?.enabled, true, "Native HTTP patching breaks fetch response streaming");
const manifest = await readFile(new URL("android/app/src/main/AndroidManifest.xml", mobileRoot), "utf8");
assert.match(manifest, /android:usesCleartextTraffic="false"/);
assert.match(manifest, /android:networkSecurityConfig="@xml\/network_security_config"/);
const network = await readFile(new URL("android/app/src/main/res/xml/network_security_config.xml", mobileRoot), "utf8");
assert.match(network, /cleartextTrafficPermitted="false"/);
assert.match(network, /certificates src="user"/);
const plist = await readFile(new URL("ios/App/App/Info.plist", mobileRoot), "utf8");
for (const key of ["NSCameraUsageDescription", "NSPhotoLibraryUsageDescription", "NSPhotoLibraryAddUsageDescription", "NSLocalNetworkUsageDescription"]) {
	assert.match(plist, new RegExp(`<key>${key}</key>\\s*<string>[^<]+</string>`));
}
assert.doesNotMatch(plist, /NSAllowsArbitraryLoads/);
const xcode = await readFile(new URL("ios/App/App.xcodeproj/project.pbxproj", mobileRoot), "utf8");
const targets = [...xcode.matchAll(/IPHONEOS_DEPLOYMENT_TARGET = ([^;]+);/g)];
assert.equal(targets.length, 4);
for (const [, version] of targets) assert.equal(version, "17.4");
const swiftPackage = await readFile(new URL("ios/App/CapApp-SPM/Package.swift", mobileRoot), "utf8");
assert.match(swiftPackage, /platforms: \[\.iOS\("17\.4"\)\]/);
const icon = await readFile(new URL("ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png", mobileRoot));
assert.equal(icon.readUInt32BE(16), 1024);
assert.equal(icon.readUInt32BE(20), 1024);
assert.equal(icon[25], 2, "The iOS app icon must be RGB with no alpha channel");
const packageJson = JSON.parse(await readFile(new URL("package.json", mobileRoot), "utf8"));
for (const [name, version] of Object.entries({ ...packageJson.dependencies, ...packageJson.devDependencies })) {
	assert.match(version, /^\d+\.\d+\.\d+$/, `${name} must use an exact registry version`);
}
const build = spawnSync(process.execPath, ["node_modules/vite/bin/vite.js", "build", "--config", "vite.config.js"], {
	cwd: fileURLToPath(mobileRoot), stdio: "inherit",
});
assert.equal(build.status, 0, "Mobile production bundle must build");
const html = await readFile(new URL("dist/index.html", mobileRoot), "utf8");
const policy = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)"/);
assert.ok(policy, "Native bundle must include a Content Security Policy");
assert.equal(policy[1], "default-src 'self'; script-src 'self'; style-src 'self'; connect-src https:; img-src 'self' data:; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'");
assert.deepEqual((await readdir(new URL("dist/", mobileRoot))).sort(), ["index.html", "native-runtime.js", "shell.css", "shell.js"], "The package must contain only the offline launcher and native runtime");
assert.match(html, /src="shell\.js"/);
assert.doesNotMatch(html, /app\.js|styles\.css|<iframe/);
assert.equal(await readFile(new URL("dist/shell.js", mobileRoot), "utf8"), await readFile(new URL("shell/shell.js", mobileRoot), "utf8"));
const runtime = await readFile(new URL("dist/native-runtime.js", mobileRoot), "utf8");
assert.match(runtime, /HuStudyNative/);
assert.doesNotMatch(runtime, /import\s*\(/, "The document-start native runtime must be self-contained");
console.log("Mobile syntax, native transport configuration and remote shell bundle checks passed.");
