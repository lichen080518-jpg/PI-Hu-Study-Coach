package cn.huxueban.coach;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "HuStudyShell")
public class HuStudyShellPlugin extends Plugin {
    @Override
    public void load() {
        // Capacitor appends this after its core and plugin headers in the document-start script.
        bridge.injectScriptBeforeLoad("native-runtime.js");
        bridge.getWebView().removeJavascriptInterface("androidBridge");
        bridge.setWebViewClient(new HuStudyWebViewClient(bridge, (MainActivity) getActivity()));
    }

    @PluginMethod
    public void getConfiguration(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            MainActivity activity = (MainActivity) getActivity();
            if (!activity.isTrustedPage(bridge.getWebView().getUrl())) {
                call.reject("当前页面没有访问应用配置的权限。");
                return;
            }
            JSObject result = new JSObject()
                .put("serverOrigin", activity.getServerOrigin())
                .put("mode", activity.isLauncherMode() ? "launcher" : "remote")
                .put("bridgeVersion", 1);
            String errorMessage = activity.getConnectionError();
            if (errorMessage != null) result.put("errorMessage", errorMessage);
            call.resolve(result);
        });
    }

    @PluginMethod
    public void connect(PluginCall call) {
        String input = call.getString("origin");
        if (input == null) {
            call.reject("请填写服务器地址。");
            return;
        }
        final String origin;
        try {
            origin = ServerOrigin.parse(input);
        } catch (IllegalArgumentException error) {
            call.reject(error.getMessage());
            return;
        }
        getActivity().runOnUiThread(() -> {
            MainActivity activity = (MainActivity) getActivity();
            if (!activity.isLauncherMode() || !activity.isTrustedPage(bridge.getWebView().getUrl())) {
                call.reject("请先打开应用的服务器连接设置。");
                return;
            }
            if (!activity.saveServerOrigin(origin)) {
                call.reject("无法保存服务器地址，请重试。");
                return;
            }
            call.resolve();
            bridge.getWebView().post(activity::connectToServer);
        });
    }

    @PluginMethod
    public void showSettings(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            MainActivity activity = (MainActivity) getActivity();
            if (!activity.isTrustedPage(bridge.getWebView().getUrl())) {
                call.reject("当前页面没有打开连接设置的权限。");
                return;
            }
            call.resolve();
            bridge.getWebView().post(() -> activity.showConnectionSettings(null));
        });
    }
}
