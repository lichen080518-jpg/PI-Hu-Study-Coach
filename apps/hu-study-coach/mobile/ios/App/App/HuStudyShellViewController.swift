// Rebuilds the Capacitor bridge when connecting to a server or returning to the local launcher.
import UIKit
import WebKit
import Capacitor

final class HuStudyShellViewController: CAPBridgeViewController {
    static let serverPreference = "HuStudyShell.serverOrigin"
    private(set) var serverOrigin = ""
    private(set) var launcherMode = true
    private(set) var connectionError: String?
    private var requestedLauncher = false
    private var changingBridge = false
    private var shellDelegate: HuStudyWebViewDelegate?
    private var messageGate: HuStudyBridgeMessageHandler?

    convenience init(launcher: Bool = false, errorMessage: String? = nil) {
        self.init(nibName: nil, bundle: nil)
        requestedLauncher = launcher
        connectionError = errorMessage
    }

    override func instanceDescriptor() -> InstanceDescriptor {
        let descriptor = super.instanceDescriptor()
        let storedOrigin = UserDefaults.standard.string(forKey: Self.serverPreference) ?? ""
        do {
            serverOrigin = storedOrigin.isEmpty ? "" : try HuStudyServerOrigin.parse(storedOrigin)
        } catch {
            serverOrigin = ""
            connectionError = "保存的服务器地址无效，请重新填写。"
        }
        launcherMode = requestedLauncher || serverOrigin.isEmpty
        descriptor.serverURL = launcherMode ? nil : serverOrigin
        descriptor.urlScheme = "capacitor"
        descriptor.urlHostname = "localhost"
        descriptor.allowedNavigationHostnames = []
        descriptor.appStartPath = nil
        descriptor.appLocation = Bundle.main.bundleURL.appendingPathComponent("public", isDirectory: true)
        // A fresh local bridge is required on error so that its origin and injected scripts agree.
        descriptor.errorPath = nil
        return descriptor
    }

    override func capacitorDidLoad() {
        guard let bridge, let webView,
              let original = webView.navigationDelegate as? WebViewDelegationHandler else {
            preconditionFailure("Capacitor 8.6 WebView delegation is required by the application shell")
        }
        let plugin = HuStudyShellPlugin()
        plugin.owner = self
        bridge.registerPluginInstance(plugin)

        let gate = HuStudyBridgeMessageHandler(owner: self, forwarded: original)
        messageGate = gate
        let content = webView.configuration.userContentController
        content.removeScriptMessageHandler(forName: "bridge")
        content.add(gate, name: "bridge")

        let delegate = HuStudyWebViewDelegate(owner: self, forwarded: original)
        shellDelegate = delegate
        webView.navigationDelegate = delegate
        webView.uiDelegate = delegate

        do {
            let path = Bundle.main.bundleURL.appendingPathComponent("public/native-runtime.js")
            let runtime = try String(contentsOf: path, encoding: .utf8)
            let trustedOrigin = launcherMode ? "capacitor://localhost" : serverOrigin
            let encoded = String(decoding: try JSONEncoder().encode(trustedOrigin), as: UTF8.self)
            let guardedRuntime = """
            (() => {
              if (window !== window.top) return;
              const expected = new URL(\(encoded));
              if (location.protocol !== expected.protocol || location.hostname !== expected.hostname || location.port !== expected.port) return;
              \(runtime)
            })();
            """
            // All Capacitor core/plugin scripts are already registered; the first document has not loaded yet.
            content.addUserScript(WKUserScript(source: guardedRuntime, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        } catch {
            preconditionFailure("The native runtime must be present in the application bundle: \(error)")
        }
    }

    func isTrustedPage(_ url: URL?) -> Bool {
        HuStudyServerOrigin.matches(launcherMode ? "capacitor://localhost" : serverOrigin, url: url)
    }

    func isTrustedOrigin(_ origin: WKSecurityOrigin) -> Bool {
        HuStudyServerOrigin.matches(
            launcherMode ? "capacitor://localhost" : serverOrigin,
            scheme: origin.protocol, host: origin.host, port: origin.port
        )
    }

    func connectToServer() {
        replaceBridge(with: HuStudyShellViewController())
    }

    func showConnectionSettings(errorMessage: String? = nil) {
        replaceBridge(with: HuStudyShellViewController(launcher: true, errorMessage: errorMessage))
    }

    private func replaceBridge(with controller: HuStudyShellViewController) {
        guard !changingBridge, let window = view.window else { return }
        changingBridge = true
        webView?.stopLoading()
        window.rootViewController = controller
    }
}
