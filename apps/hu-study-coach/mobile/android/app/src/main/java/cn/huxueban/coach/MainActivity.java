package cn.huxueban.coach;

import android.content.pm.PackageInfo;
import android.content.pm.ApplicationInfo;
import android.net.Uri;
import android.os.Bundle;
import android.widget.TextView;
import androidx.activity.EdgeToEdge;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.CapConfig;
import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

public class MainActivity extends BridgeActivity {
    private static final String PREFERENCES = "HuStudyShell";
    private static final String SERVER_ORIGIN = "serverOrigin";
    private static final String LAUNCHER = "huStudyLauncher";
    private static final String ERROR_MESSAGE = "huStudyError";
    private String serverOrigin = "";
    private boolean launcherMode;
    private boolean changingBridge;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        EdgeToEdge.enable(this);
        super.onCreate(savedInstanceState);
    }

    @Override
    @SuppressWarnings("deprecation")
    protected void load() {
        serverOrigin = getSharedPreferences(PREFERENCES, MODE_PRIVATE).getString(SERVER_ORIGIN, "");
        try {
            if (!serverOrigin.isEmpty()) serverOrigin = ServerOrigin.parse(serverOrigin);
        } catch (IllegalArgumentException error) {
            serverOrigin = "";
            getIntent().putExtra(ERROR_MESSAGE, "保存的服务器地址无效，请重新填写。");
        }
        launcherMode = serverOrigin.isEmpty() || getIntent().getBooleanExtra(LAUNCHER, false);

        PackageInfo provider = WebViewCompat.getCurrentWebViewPackage(this);
        int major = provider != null && provider.versionName != null
            ? Integer.parseInt(provider.versionName.split("\\.")[0]) : 0;
        // Fail closed instead of allowing Capacitor's unrestricted legacy JavaScript interface.
        if (major < 119 || !WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)
            || !WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            TextView message = new TextView(this);
            message.setPadding(32, 80, 32, 32);
            message.setText("请先更新 Android System WebView 或 Chrome 至 119 或更新版本，再打开沪学伴。");
            setContentView(message);
            return;
        }

        try (BufferedReader reader = new BufferedReader(new InputStreamReader(getAssets().open("capacitor.config.json"), StandardCharsets.UTF_8))) {
            StringBuilder json = new StringBuilder();
            String line;
            while ((line = reader.readLine()) != null) json.append(line);
            JSONObject settings = new JSONObject(json.toString());
            JSONObject server = new JSONObject();
            server.put("hostname", "localhost");
            server.put("androidScheme", "https");
            server.put("allowNavigation", new JSONArray());
            if (!launcherMode) server.put("url", serverOrigin);
            settings.put("server", server);
            JSONObject android = settings.optJSONObject("android");
            if (android == null) android = new JSONObject();
            android.put("minWebViewVersion", 119);
            android.put("useLegacyBridge", false);
            android.put("allowMixedContent", false);
            android.put("webContentsDebuggingEnabled", (getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0);
            settings.put("android", android);

            if (major < 140) {
                // Match SystemBars: older providers pad the WebView inside the light native window.
                settings.getJSONObject("plugins").getJSONObject("SystemBars").put("style", "LIGHT");
            }
            // CapConfig.Builder 8.6 lacks a minimum-WebView setter; preserve the checked-in JSON configuration.
            config = new CapConfig(getAssets(), settings);
        } catch (IOException | JSONException error) {
            throw new IllegalStateException("Unable to configure the application shell", error);
        }
        registerPlugin(HuStudyShellPlugin.class);
        super.load();
    }

    String getServerOrigin() {
        return serverOrigin;
    }

    boolean isLauncherMode() {
        return launcherMode;
    }

    String getConnectionError() {
        return getIntent().getStringExtra(ERROR_MESSAGE);
    }

    boolean isTrustedPage(Uri url) {
        return ServerOrigin.matches(launcherMode ? "https://localhost" : serverOrigin, url);
    }

    boolean isTrustedPage(String url) {
        return url != null && isTrustedPage(Uri.parse(url));
    }

    boolean saveServerOrigin(String origin) {
        return getSharedPreferences(PREFERENCES, MODE_PRIVATE).edit().putString(SERVER_ORIGIN, origin).commit();
    }

    void connectToServer() {
        if (changingBridge) return;
        changingBridge = true;
        getIntent().removeExtra(LAUNCHER);
        getIntent().removeExtra(ERROR_MESSAGE);
        recreate();
    }

    void showConnectionSettings(String errorMessage) {
        if (changingBridge) return;
        changingBridge = true;
        getIntent().putExtra(LAUNCHER, true);
        if (errorMessage == null) getIntent().removeExtra(ERROR_MESSAGE);
        else getIntent().putExtra(ERROR_MESSAGE, errorMessage);
        if (bridge != null) bridge.getWebView().stopLoading();
        recreate();
    }
}
