// The native shell installs this adapter before the server's page modules execute.

export function getNativePlatform() {
	return window.HuStudyNative ?? null;
}
