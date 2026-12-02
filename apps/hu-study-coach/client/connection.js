// The native shell owns the server address; the remote page can return to settings or load a newer page.
import { clearClientSession, serverAddress } from "./api.js";
import { getNativePlatform } from "./platform.js";

export function initializeConnection(notice) {
	const native = getNativePlatform();
	if (!native) return;
	document.body.classList.add("native-app");
	const status = document.querySelector("#connection-status");
	status.hidden = false;
	status.innerHTML = `<span class="small connection-address"></span><div class="row">
		<button type="button" class="button plain small" data-server-settings>服务连接</button>
		<button type="button" class="button plain small" data-refresh-page>刷新页面</button></div>`;
	status.querySelector(".connection-address").textContent = serverAddress();
	const settings = status.querySelector("[data-server-settings]");
	settings.addEventListener("click", async () => {
		if (!confirmLeavingDraft("更改服务连接")) return;
		settings.disabled = true;
		try {
			await native.openConnectionSettings();
			clearClientSession();
		} catch (error) { notice(error.message); }
		finally { settings.disabled = false; }
	});
	status.querySelector("[data-refresh-page]").addEventListener("click", () => {
		if (!confirmLeavingDraft("刷新页面")) return;
		clearClientSession();
		window.location.reload();
	});
}

function confirmLeavingDraft(action) {
	const draft = document.querySelector('#main form[data-dirty], #main form[aria-busy="true"], #upload-list li, #teacher-photo-list li');
	return !draft || window.confirm(`${action}会离开当前页面，未提交的内容将丢失。是否继续？`);
}
