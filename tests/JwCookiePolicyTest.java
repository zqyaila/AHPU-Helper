package cn.ahpu.erke;

import java.net.CookieHandler;
import java.net.URI;
import java.util.Collections;
import java.util.List;
import java.util.Map;

/** 仅测试 Java 默认处理器的路由，不发请求，不依赖 Android SDK。 */
public final class JwCookiePolicyTest {
    private static final Map<String, List<String>> EMPTY = Collections.emptyMap();

    private static final class Fake extends CookieHandler {
        int reads, writes;
        @Override public Map<String, List<String>> get(URI uri, Map<String, List<String>> headers) {
            reads++;
            return Collections.singletonMap("Cookie", Collections.singletonList("ambient=demo"));
        }
        @Override public void put(URI uri, Map<String, List<String>> headers) { writes++; }
    }

    public static void main(String[] args) throws Exception {
        CookieHandler original = CookieHandler.getDefault();
        try {
            Fake fake = new Fake();
            CookieHandler.setDefault(fake);
            JwCookiePolicy.install();
            CookieHandler active = CookieHandler.getDefault();
            JwCookiePolicy.install();
            if (active != CookieHandler.getDefault()) throw new AssertionError("nested handler");
            for (String url : new String[]{"http://xjwxt.ahpu.edu.cn/ahpu/", "https://WEBVPN.ahpu.edu.cn/", "https://webvpn.ahpu.edu.cn:10443/"}) {
                URI uri = URI.create(url);
                if (!active.get(uri, EMPTY).isEmpty()) throw new AssertionError("ambient state");
                active.put(uri, EMPTY);
            }
            if (fake.reads != 0 || fake.writes != 0) throw new AssertionError("shared state touched");
            for (String url : new String[]{"https://ids.ahpu.edu.cn/", "http://2ndc.ahpu.edu.cn/", "https://webvpn.ahpu.edu.cn.example.invalid/"}) {
                URI uri = URI.create(url);
                if (!active.get(uri, EMPTY).containsKey("Cookie")) throw new AssertionError("delegate lost");
                active.put(uri, EMPTY);
            }
            if (fake.reads != 3 || fake.writes != 3) throw new AssertionError("delegate not preserved");
            System.out.println("JwCookiePolicy OK");
        } finally {
            CookieHandler.setDefault(original);
        }
    }
}
