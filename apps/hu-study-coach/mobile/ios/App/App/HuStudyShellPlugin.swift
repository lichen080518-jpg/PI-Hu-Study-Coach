// Exposes only shell configuration and explicit server-connection changes.
import Foundation
import Capacitor

@objc(HuStudyShellPlugin)
final class HuStudyShellPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "HuStudyShellPlugin"
    let jsName = "HuStudyShell"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "getConfiguration", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "connect", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "showSettings", returnType: CAPPluginReturnPromise)
    ]
    weak var owner: HuStudyShellViewController?

    @objc func getConfiguration(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            guard let owner = self?.owner, owner.isTrustedPage(owner.webView?.url) else {
                call.reject("当前页面没有访问应用配置的权限。")
                return
            }
            var configuration: PluginCallResultData = [
                "serverOrigin": owner.serverOrigin,
                "mode": owner.launcherMode ? "launcher" : "remote",
                "bridgeVersion": 1
            ]
            if let message = owner.connectionError { configuration["errorMessage"] = message }
            call.resolve(configuration)
        }
    }

    @objc func connect(_ call: CAPPluginCall) {
        guard let input = call.getString("origin") else {
            call.reject("请填写服务器地址。")
            return
        }
        let origin: String
        do {
            origin = try HuStudyServerOrigin.parse(input)
        } catch {
            call.reject(error.localizedDescription)
            return
        }
        DispatchQueue.main.async { [weak self] in
            guard let owner = self?.owner, owner.launcherMode, owner.isTrustedPage(owner.webView?.url) else {
                call.reject("请先打开应用的服务器连接设置。")
                return
            }
            UserDefaults.standard.set(origin, forKey: HuStudyShellViewController.serverPreference)
            call.resolve()
            DispatchQueue.main.async { owner.connectToServer() }
        }
    }

    @objc func showSettings(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            guard let owner = self?.owner, owner.isTrustedPage(owner.webView?.url) else {
                call.reject("当前页面没有打开连接设置的权限。")
                return
            }
            call.resolve()
            DispatchQueue.main.async { owner.showConnectionSettings() }
        }
    }
}
