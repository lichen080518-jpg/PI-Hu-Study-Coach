import { getNativePlatform } from "./platform.js";

export function nativePhotoControls() {
	return getNativePlatform() ? `<div class="row"><button class="button secondary" type="button" data-native-photo="camera">拍摄一页</button>
		<button class="button secondary" type="button" data-native-photo="gallery">从相册添加</button></div>` : "";
}

export function bindNativePhotos(form, onFiles) {
	const native = getNativePlatform();
	if (!native) return;
	const buttons = [...form.querySelectorAll("[data-native-photo]")];
	for (const button of buttons) {
		button.addEventListener("click", async () => {
			for (const control of buttons) control.disabled = true;
			const feedback = form.querySelector(".form-error");
			feedback.textContent = "";
			try {
				const selection = button.dataset.nativePhoto === "camera" ? [await native.takePhoto()].filter(Boolean) : await native.choosePhotos();
				if (form.isConnected && selection.length) onFiles(selection);
			} catch (error) {
				if (form.isConnected) feedback.textContent = error.message;
			} finally {
				for (const control of buttons) control.disabled = false;
			}
		});
	}
}
