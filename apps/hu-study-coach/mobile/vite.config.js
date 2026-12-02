// Builds the native runtime and offline launcher; business pages stay on the server.
import { cp } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const mobileRoot = new URL("./", import.meta.url);

export default defineConfig({
	root: fileURLToPath(mobileRoot),
	publicDir: false,
	plugins: [{
		name: "hu-study-shell-assets",
		generateBundle(_options, bundle) {
			for (const output of Object.values(bundle)) {
				if (output.type === "chunk" && Object.keys(output.modules).some((id) => id.replaceAll("\\", "/").includes("/hu-study-coach/client/"))) {
					throw new Error("手机壳不能包含 client/ 业务页面代码。");
				}
			}
		},
		async closeBundle() {
			await cp(new URL("shell/", mobileRoot), new URL("dist/", mobileRoot), { recursive: true });
		},
	}],
	build: {
		outDir: "dist",
		emptyOutDir: true,
		target: ["chrome119", "safari17.4"],
		lib: {
			entry: fileURLToPath(new URL("src/main.js", mobileRoot)),
			name: "HuStudyShellRuntime",
			formats: ["iife"],
			fileName: () => "native-runtime.js",
		},
	},
});
