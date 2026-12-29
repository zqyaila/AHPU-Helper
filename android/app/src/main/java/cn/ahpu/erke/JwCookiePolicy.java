package cn.ahpu.erke;

import java.io.IOException;
import java.net.CookieHandler;
import java.net.URI;
import java.util.Collections;
import java.util.List;
import java.util.Map;

/**
 * 教务直连和网关由前端按次管理 Cookie。禁止 URLConnection 在这两个站点
 * 自动叠加或回写 WebView 的共享状态。既不清空 WebView，也不更改统一认证、
 * 二课或请假的默认处理。此策略针对进程内所有 URLConnection，按主机精确匹配。
 */
final class JwCookiePolicy extends CookieHandler {
    private final CookieHandler delegate;

    private JwCookiePolicy(CookieHandler delegate) {
        this.delegate = delegate;
    }

    static synchronized void install() {
        CookieHandler current = CookieHandler.getDefault();
        if (current != null && !(current instanceof JwCookiePolicy)) {
            CookieHandler.setDefault(new JwCookiePolicy(current));
        }
    }

    private static boolean isolated(URI uri) {
        String host = uri.getHost();
        return "xjwxt.ahpu.edu.cn".equalsIgnoreCase(host) || "webvpn.ahpu.edu.cn".equalsIgnoreCase(host);
    }

    @Override
    public Map<String, List<String>> get(URI uri, Map<String, List<String>> headers) throws IOException {
        return isolated(uri) ? Collections.emptyMap() : delegate.get(uri, headers);
    }

    @Override
    public void put(URI uri, Map<String, List<String>> headers) throws IOException {
        if (!isolated(uri)) delegate.put(uri, headers);
    }
}
