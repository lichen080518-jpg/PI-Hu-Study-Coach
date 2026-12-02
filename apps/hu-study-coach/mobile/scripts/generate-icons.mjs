// Renders the checked-in geometric SVG into Android and iOS launcher assets.
import { readFile, readdir, writeFile } from "node:fs/promises";
import { Resvg } from "@resvg/resvg-js";
import { PNG } from "pngjs";

const root = new URL("../", import.meta.url);
const svg = await readFile(new URL("assets/icon.svg", root), "utf8");
const foreground = svg.replace(/\s*<rect[^>]+\/>/, "");
const render = (source, width) => new Resvg(source, { fitTo: { mode: "width", value: width }, font: { loadSystemFonts: false } }).render().asPng();
for (const [density, scale] of [["mdpi", 1], ["hdpi", 1.5], ["xhdpi", 2], ["xxhdpi", 3], ["xxxhdpi", 4]]) {
	const folder = `android/app/src/main/res/mipmap-${density}/`;
	const image = render(svg, 48 * scale);
	await writeFile(new URL(`${folder}ic_launcher.png`, root), image);
	await writeFile(new URL(`${folder}ic_launcher_round.png`, root), image);
	await writeFile(new URL(`${folder}ic_launcher_foreground.png`, root), render(foreground, 108 * scale));
}
const paths = [...foreground.matchAll(/<path\s+([^>]+)\/>/g)].map(([, attributes]) => {
	const values = Object.fromEntries([...attributes.matchAll(/([\w-]+)="([^"]*)"/g)].map(([, key, value]) => [key, value]));
	const android = { pathData: values.d, fillColor: values.fill === "none" ? "#00000000" : values.fill };
	for (const [svgName, androidName] of [["stroke", "strokeColor"], ["stroke-width", "strokeWidth"], ["stroke-linecap", "strokeLineCap"], ["stroke-linejoin", "strokeLineJoin"]]) {
		if (values[svgName]) android[androidName] = values[svgName];
	}
	return `    <path ${Object.entries(android).map(([key, value]) => `android:${key}="${value}"`).join(" ")} />`;
});
const vector = `<?xml version="1.0" encoding="utf-8"?>\n<vector xmlns:android="http://schemas.android.com/apk/res/android" android:width="108dp" android:height="108dp" android:viewportWidth="1024" android:viewportHeight="1024">\n${paths.join("\n")}\n</vector>\n`;
await writeFile(new URL("android/app/src/main/res/drawable-v24/ic_launcher_foreground.xml", root), vector);
const background = '<?xml version="1.0" encoding="utf-8"?>\n<resources><color name="ic_launcher_background">#12352e</color></resources>\n';
await writeFile(new URL("android/app/src/main/res/values/ic_launcher_background.xml", root), background);
await writeFile(new URL("android/app/src/main/res/drawable/ic_launcher_background.xml", root), '<?xml version="1.0" encoding="utf-8"?>\n<shape xmlns:android="http://schemas.android.com/apk/res/android"><solid android:color="#12352e" /></shape>\n');
for (const name of ["ic_launcher", "ic_launcher_round"]) {
	await writeFile(new URL(`android/app/src/main/res/mipmap-anydpi-v26/${name}.xml`, root), '<?xml version="1.0" encoding="utf-8"?>\n<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">\n    <background android:drawable="@color/ic_launcher_background" />\n    <foreground android:drawable="@drawable/ic_launcher_foreground" />\n</adaptive-icon>\n');
}
// iOS app icons must have no alpha channel, including when every source pixel is opaque.
const iosIcon = PNG.sync.write(PNG.sync.read(render(svg, 1024)), { colorType: 2 });
await writeFile(new URL("ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png", root), iosIcon);
const pathsOnly = [...svg.matchAll(/<path[^>]+\/>/g)].map(([path]) => path).join("");
function splash(width, height) {
	const size = Math.min(width, height) * 0.6;
	return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect width="${width}" height="${height}" fill="#12352e"/><svg x="${(width - size) / 2}" y="${(height - size) / 2}" width="${size}" height="${size}" viewBox="0 0 1024 1024">${pathsOnly}</svg></svg>`;
}
const resources = new URL("android/app/src/main/res/", root);
for (const folder of await readdir(resources, { withFileTypes: true })) {
	if (!folder.isDirectory() || !folder.name.startsWith("drawable")) continue;
	const location = new URL(`${folder.name}/splash.png`, resources);
	const png = await readFile(location).catch((error) => { if (error.code === "ENOENT") return null; throw error; });
	if (!png) continue;
	const width = png.readUInt32BE(16);
	const height = png.readUInt32BE(20);
	await writeFile(location, render(splash(width, height), width));
}
for (const file of ["splash-2732x2732.png", "splash-2732x2732-1.png", "splash-2732x2732-2.png"]) {
	await writeFile(new URL(`ios/App/App/Assets.xcassets/Splash.imageset/${file}`, root), render(splash(2732, 2732), 2732));
}
console.log("Generated Android vector/adaptive/legacy icons, the iOS 1024px icon and launch images.");
