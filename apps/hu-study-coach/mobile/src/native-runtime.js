// Connects the shared client to native camera, files and application lifecycle APIs.
import { App } from "@capacitor/app";
import { Browser } from "@capacitor/browser";
import { Camera, CameraErrorCode, EncodingType, MediaTypeSelection } from "@capacitor/camera";
import { Capacitor, registerPlugin, SystemBars, SystemBarsStyle, SystemBarType } from "@capacitor/core";
import { FileTransfer } from "@capacitor/file-transfer";
import { FileViewer } from "@capacitor/file-viewer";
import { Directory, Filesystem } from "@capacitor/filesystem";
import { Share } from "@capacitor/share";

const fileDirectory = "hu-study-documents";
const cacheLifetime = 24 * 60 * 60 * 1000;
const cancelledCameraActions = new Set([
	CameraErrorCode.TakePhotoCancelled,
	CameraErrorCode.EditPhotoCancelled,
	CameraErrorCode.ChooseMediaCancelled,
]);

if (Capacitor.isNativePlatform() && window === window.top) {
	const shell = registerPlugin("HuStudyShell");
	window.HuStudyNative = {
		version: 1,
		shell,
		takePhoto,
		choosePhotos,
		openPdf,
		async openExternal(url) {
			const target = new URL(url);
			if (target.protocol !== "https:") throw new Error("仅支持打开 HTTPS 外部页面。");
			await Browser.open({ url: target.href, toolbarColor: "#12352e" });
		},
		onResume(callback) { void App.addListener("resume", callback); },
		onBack(callback) { void App.addListener("backButton", callback); },
		async minimize() { await App.minimizeApp(); },
		async openConnectionSettings() { await shell.showSettings(); },
	};
	if (Capacitor.getPlatform() === "android") {
		// MainActivity chooses status bar contrast using the same provider fallback as SystemBars.
		void SystemBars.setStyle({ bar: SystemBarType.NavigationBar, style: SystemBarsStyle.Light }).catch(() => {});
	} else {
		// Style names describe the background: Dark uses light text above the green header.
		void SystemBars.setStyle({ bar: SystemBarType.StatusBar, style: SystemBarsStyle.Dark }).catch(() => {});
	}
}

async function takePhoto() {
	try {
		const photo = await Camera.takePhoto({
			quality: 95,
			encodingType: EncodingType.JPEG,
			correctOrientation: true,
			saveToGallery: false,
			includeMetadata: true,
		});
		return await photoFile(photo);
	} catch (error) {
		if (cancelledCameraActions.has(error.code)) return null;
		throw cameraFailure(error);
	}
}

async function choosePhotos() {
	try {
		const { results } = await Camera.chooseFromGallery({
			mediaType: MediaTypeSelection.Photo,
			allowMultipleSelection: true,
			limit: 12,
			quality: 100,
			correctOrientation: true,
			includeMetadata: true,
		});
		const files = [];
		for (const photo of results) files.push(await photoFile(photo));
		return files;
	} catch (error) {
		if (cancelledCameraActions.has(error.code)) return [];
		throw cameraFailure(error);
	}
}

async function photoFile(photo) {
	// Native camera results include a reduced thumbnail; grading needs the original file URI.
	if (!photo.uri) throw new Error("未能读取照片原图，请重新选择。");
	if (photo.metadata?.size > 12 * 1024 * 1024) throw new Error("照片超过 12 MiB，请调整拍摄分辨率后重试。");
	const format = photo.metadata?.format.toLowerCase() ?? "jpeg";
	const extension = format === "jpg" ? "jpeg" : format;
	if (!["jpeg", "png", "webp"].includes(extension)) throw new Error("请选择 JPEG、PNG 或 WebP 照片。");
	const { data } = await Filesystem.readFile({ path: photo.uri });
	const binary = atob(data);
	const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
	return new File([bytes], `试卷-${Date.now()}-${crypto.randomUUID().slice(0, 8)}.${extension}`, {
		type: `image/${extension}`,
		lastModified: Date.now(),
	});
}

function cameraFailure(error) {
	const denied = error.code === CameraErrorCode.CameraPermissionDenied || error.code === CameraErrorCode.GalleryPermissionDenied;
	return new Error(denied ? "请在系统设置中允许沪学伴使用相机或照片，再重试。" : error.message || "读取照片失败，请重试。", { cause: error });
}

async function openPdf({ url, headers, fileName, signal }, action) {
	signal.throwIfAborted();
	const target = new URL(url);
	if (target.protocol !== "https:" || target.origin !== location.origin || !target.pathname.startsWith("/api/") || target.username || target.password) {
		throw new Error("文件需从当前连接的 HTTPS 服务下载。");
	}
	await prepareFileCache();
	signal.throwIfAborted();
	const safeName = (fileName || "沪学伴练习卷.pdf").replace(/[\u0000-\u001f<>:"/\\|?*]/g, "_").slice(-120);
	const path = `${fileDirectory}/${Date.now()}-${crypto.randomUUID().slice(0, 8)}-${safeName}`;
	const { uri } = await Filesystem.getUri({ directory: Directory.Cache, path });
	try {
		signal.throwIfAborted();
		await FileTransfer.downloadFile({
			url: target.href,
			path: uri,
			headers: { ...headers, Origin: location.origin },
			disableRedirects: true,
			connectTimeout: 30_000,
			readTimeout: 180_000,
		});
	} catch (error) {
		await Filesystem.deleteFile({ directory: Directory.Cache, path }).catch(() => {});
		signal.throwIfAborted();
		const status = error.data?.httpStatus;
		const failure = new Error(status === 401 ? "登录已过期，请重新登录后下载。" : "文件下载失败，请检查服务连接和证书后重试。", { cause: error });
		failure.status = status;
		throw failure;
	}
	if (signal.aborted) {
		await Filesystem.deleteFile({ directory: Directory.Cache, path }).catch(() => {});
		signal.throwIfAborted();
	}
	try {
		signal.throwIfAborted();
		if (action === "share") await Share.share({ title: safeName, files: [uri], dialogTitle: "分享或保存练习卷" });
		else await FileViewer.openDocumentFromLocalPath({ path: uri });
	} catch (error) {
		signal.throwIfAborted();
		if (action === "share" && error.message === "Share canceled") return;
		throw new Error(action === "share" ? "分享未完成，可重新尝试。" : "无法打开文件，请安装可查看 PDF 或图片的应用，或使用分享保存。", { cause: error });
	}
}

async function prepareFileCache() {
	const listing = await Filesystem.readdir({ directory: Directory.Cache, path: fileDirectory }).catch(async (error) => {
		if (error.code !== "OS-PLUG-FILE-0008") throw error;
		await Filesystem.mkdir({ directory: Directory.Cache, path: fileDirectory, recursive: true });
		return { files: [] };
	});
	const ordered = listing.files.filter((file) => file.type === "file").sort((left, right) => right.mtime - left.mtime);
	const expired = ordered.filter((file, index) => index >= 19 || Date.now() - file.mtime >= cacheLifetime);
	await Promise.allSettled(expired.map((file) => Filesystem.deleteFile({ directory: Directory.Cache, path: `${fileDirectory}/${file.name}` })));
}
