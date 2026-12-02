package cn.huxueban.coach;

import android.net.Uri;
import java.net.InetAddress;
import java.net.URI;
import java.net.URISyntaxException;
import java.net.UnknownHostException;
import java.util.Locale;

final class ServerOrigin {
    private ServerOrigin() {}

    static String parse(String input) {
        try {
            URI url = new URI(input.trim());
            String path = url.getRawPath();
            if (!"https".equalsIgnoreCase(url.getScheme()) || url.getHost() == null
                || url.getRawUserInfo() != null || url.getRawQuery() != null || url.getRawFragment() != null
                || (path != null && !path.isEmpty() && !path.equals("/"))
                || url.getPort() == 0 || url.getPort() > 65535) {
                throw new IllegalArgumentException("请输入完整的 HTTPS 服务器地址，不要包含账号、路径、查询参数或锚点。");
            }
            String host = url.getHost().toLowerCase(Locale.ROOT);
            if (host.startsWith("[")) host = host.substring(1, host.length() - 1);
            if (host.endsWith(".")) host = host.substring(0, host.length() - 1);
            if (host.equals("localhost") || host.endsWith(".localhost") || host.contains("%")) {
                throw new IllegalArgumentException("请使用服务器电脑的局域网地址，不能使用 localhost 或本机回环地址。");
            }
            if (host.contains("x") && host.matches("(?:0x[0-9a-f]+|[0-9]+)(?:\\.(?:0x[0-9a-f]+|[0-9]+))*")) {
                throw new IllegalArgumentException("请使用标准格式的局域网 IP 地址。");
            }
            if (host.contains(":") || host.matches("[0-9.]+")) {
                if (!host.contains(":")) {
                    String[] parts = host.split("\\.", -1);
                    if (parts.length != 4) throw new IllegalArgumentException("请输入完整的局域网 IP 地址。");
                    for (String part : parts) {
                        if (part.isEmpty() || part.length() > 3 || (part.length() > 1 && part.startsWith("0"))
                            || Integer.parseInt(part) > 255) {
                            throw new IllegalArgumentException("服务器 IP 地址无效。");
                        }
                    }
                }
                InetAddress address = InetAddress.getByName(host);
                if (address.isLoopbackAddress() || address.isAnyLocalAddress()) {
                    throw new IllegalArgumentException("请使用服务器电脑的局域网地址，不能使用本机回环地址。");
                }
            }
            return new URI("https", null, host, url.getPort() == 443 ? -1 : url.getPort(), null, null, null).toString();
        } catch (URISyntaxException | UnknownHostException error) {
            throw new IllegalArgumentException("服务器地址无效，请填写例如 https://192.168.1.8:3443。", error);
        }
    }

    static boolean matches(String origin, Uri candidate) {
        if (candidate == null) return false;
        try {
            return matches(origin, new URI(candidate.toString()));
        } catch (URISyntaxException error) {
            return false;
        }
    }

    static boolean matches(String origin, URI candidate) {
        if (candidate == null || candidate.getScheme() == null || candidate.getHost() == null
            || candidate.getRawUserInfo() != null) return false;
        try {
            URI expected = new URI(origin);
            int expectedPort = expected.getPort() == -1 ? 443 : expected.getPort();
            int actualPort = candidate.getPort() == -1 ? 443 : candidate.getPort();
            if (!expected.getScheme().equalsIgnoreCase(candidate.getScheme()) || expectedPort != actualPort) return false;
            if (expected.getHost().equalsIgnoreCase(candidate.getHost())) return true;
            if (expected.getHost().contains(":") && candidate.getHost().contains(":")) {
                return InetAddress.getByName(expected.getHost()).equals(InetAddress.getByName(candidate.getHost()));
            }
            return false;
        } catch (URISyntaxException | UnknownHostException error) {
            return false;
        }
    }
}
