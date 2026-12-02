// Restricts navigation and native bridge messages to the configured top-level document.
import UIKit
import WebKit
import Capacitor

final class HuStudyBridgeMessageHandler: NSObject, WKScriptMessageHandler {
    private weak var owner: HuStudyShellViewController?
    private let forwarded: WebViewDelegationHandler

    init(owner: HuStudyShellViewController, forwarded: WebViewDelegationHandler) {
        self.owner = owner
        self.forwarded = forwarded
        super.init()
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let owner, message.frameInfo.isMainFrame, owner.isTrustedOrigin(message.frameInfo.securityOrigin),
              owner.isTrustedPage(message.frameInfo.request.url) else { return }
        forwarded.userContentController(userContentController, didReceive: message)
    }
}

final class HuStudyWebViewDelegate: NSObject, WKNavigationDelegate, WKUIDelegate {
    private weak var owner: HuStudyShellViewController?
    private let forwarded: WebViewDelegationHandler

    init(owner: HuStudyShellViewController, forwarded: WebViewDelegationHandler) {
        self.owner = owner
        self.forwarded = forwarded
        super.init()
    }

    // Preserve Capacitor's alert/prompt dialogs, cookie support and loading-state callbacks.
    override func responds(to selector: Selector!) -> Bool {
        super.responds(to: selector) || forwarded.responds(to: selector)
    }

    override func forwardingTarget(for selector: Selector!) -> Any? {
        forwarded.responds(to: selector) ? forwarded : super.forwardingTarget(for: selector)
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let owner, let url = action.request.url else {
            decisionHandler(.cancel)
            return
        }
        // Frames and popups never become a second document with native privileges.
        guard action.targetFrame?.isMainFrame == true else {
            if action.targetFrame == nil && action.sourceFrame.isMainFrame && action.navigationType == .linkActivated {
                openExternal(url)
            }
            decisionHandler(.cancel)
            return
        }
        if owner.isTrustedPage(url) {
            forwarded.webView(webView, decidePolicyFor: action, decisionHandler: decisionHandler)
            return
        }
        if action.sourceFrame.isMainFrame && action.navigationType == .linkActivated {
            openExternal(url)
        } else if !owner.launcherMode {
            DispatchQueue.main.async {
                owner.showConnectionSettings(errorMessage: "服务器跳转到了未授权的地址，请检查连接设置。")
            }
        }
        decisionHandler(.cancel)
    }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse, decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        guard let owner, response.isForMainFrame, owner.isTrustedPage(response.response.url) else {
            decisionHandler(.cancel)
            return
        }
        if let response = response.response as? HTTPURLResponse, response.statusCode >= 400, !owner.launcherMode {
            decisionHandler(.cancel)
            DispatchQueue.main.async {
                owner.showConnectionSettings(errorMessage: "服务器暂时无法打开网页，请检查电脑服务后重试。")
            }
            return
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        handleFailure(error)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        handleFailure(error)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        owner?.showConnectionSettings(errorMessage: "网页进程已停止，请重新连接服务器。")
    }

    func webView(_ webView: WKWebView, didReceive challenge: URLAuthenticationChallenge, completionHandler: @escaping @MainActor (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        // Keep system certificate validation; never accept an untrusted server certificate.
        completionHandler(.performDefaultHandling, nil)
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if action.sourceFrame.isMainFrame && action.navigationType == .linkActivated, let url = action.request.url {
            openExternal(url)
        }
        return nil
    }

    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType, decisionHandler: @escaping (WKPermissionDecision) -> Void) {
        guard let owner, frame.isMainFrame, owner.isTrustedOrigin(origin) else {
            decisionHandler(.deny)
            return
        }
        decisionHandler(.prompt)
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        guard let owner, frame.isMainFrame, owner.isTrustedOrigin(frame.securityOrigin) else {
            completionHandler()
            return
        }
        forwarded.webView(webView, runJavaScriptAlertPanelWithMessage: message, initiatedByFrame: frame, completionHandler: completionHandler)
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        guard let owner, frame.isMainFrame, owner.isTrustedOrigin(frame.securityOrigin) else {
            completionHandler(false)
            return
        }
        forwarded.webView(webView, runJavaScriptConfirmPanelWithMessage: message, initiatedByFrame: frame, completionHandler: completionHandler)
    }

    func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (String?) -> Void) {
        // Capacitor's synchronous cookie bridge also uses prompt(), so apply the same frame/origin rule.
        guard let owner, frame.isMainFrame, owner.isTrustedOrigin(frame.securityOrigin) else {
            completionHandler(nil)
            return
        }
        forwarded.webView(webView, runJavaScriptTextInputPanelWithPrompt: prompt, defaultText: defaultText, initiatedByFrame: frame, completionHandler: completionHandler)
    }

    func webView(_ webView: WKWebView, requestDeviceOrientationAndMotionPermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo, decisionHandler: @escaping (WKPermissionDecision) -> Void) {
        guard let owner, frame.isMainFrame, owner.isTrustedOrigin(origin) else {
            decisionHandler(.deny)
            return
        }
        decisionHandler(.prompt)
    }

    private func handleFailure(_ error: Error) {
        guard let owner, !owner.launcherMode, (error as NSError).code != NSURLErrorCancelled else { return }
        DispatchQueue.main.async {
            owner.showConnectionSettings(errorMessage: "无法连接服务器。请检查电脑服务、局域网连接和 HTTPS 证书后重试。")
        }
    }

    private func openExternal(_ url: URL) {
        guard url.scheme == "https" || url.scheme == "http" else { return }
        UIApplication.shared.open(url, options: [:], completionHandler: nil)
    }
}
