package cn.huxueban.coach;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.net.http.SslError;
import android.webkit.SslErrorHandler;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeWebViewClient;

final class HuStudyWebViewClient extends BridgeWebViewClient {
    private final MainActivity activity;

    HuStudyWebViewClient(Bridge bridge, MainActivity activity) {
        super(bridge);
        this.activity = activity;
    }

    @Override
    public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
        Uri url = request.getUrl();
        // No embedded document may gain access to the native bridge, including a same-origin frame.
        if (!request.isForMainFrame()) return true;
        if (activity.isTrustedPage(url)) return super.shouldOverrideUrlLoading(view, request);
        if (request.hasGesture() && ("https".equalsIgnoreCase(url.getScheme()) || "http".equalsIgnoreCase(url.getScheme()))) {
            try {
                activity.startActivity(new Intent(Intent.ACTION_VIEW, url).addCategory(Intent.CATEGORY_BROWSABLE));
            } catch (ActivityNotFoundException error) {
                activity.showConnectionSettings("无法打开外部链接，请检查手机是否安装了浏览器。");
            }
        } else if (!activity.isLauncherMode()) {
            activity.showConnectionSettings("服务器跳转到了未授权的地址，请检查连接设置。");
        }
        return true;
    }

    @Override
    public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
        if (request.isForMainFrame() && !activity.isLauncherMode()) {
            activity.showConnectionSettings("无法连接服务器。请检查电脑服务、局域网连接和 HTTPS 证书后重试。");
        }
        super.onReceivedError(view, request, error);
    }

    @Override
    public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse response) {
        if (request.isForMainFrame() && !activity.isLauncherMode()) {
            activity.showConnectionSettings("服务器暂时无法打开网页，请检查电脑服务后重试。");
        }
        super.onReceivedHttpError(view, request, response);
    }

    @Override
    public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
        handler.cancel();
        if (!activity.isLauncherMode()) {
            activity.showConnectionSettings("HTTPS 证书验证失败。请检查服务器地址，并在手机上安装和信任电脑的局域网证书。");
        }
    }
}
