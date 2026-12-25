package cn.ahpu.erke;

import android.app.Activity;
import android.graphics.Color;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

/**
 * 静默重新登录。
 *
 * 业务会话（JSESSIONID）空闲超时会失效，但认证中心的 CASTGC 通常还在——
 * 只要把登录入口重新走一遍，CAS 会 302 直接放行，用户不用输密码。
 *
 * 这个 Activity 做成全透明、WebView alpha=0、无动画：成功时用户完全无感，
 * 失败（CASTGC 也没了）时几秒内自己退出，再由 JS 侧把用户引到正常的登录页。
 *
 * 判定点只有一个：URL 里出现 yb_uid。跳转链是
 * /login_ahpu.jsp → /loginService/casLogin → 302 http://2ndc.ahpu.edu.cn/yb/#/?yb_uid=xxx
 * 最后那一步是 hash 路由，可能只触发 doUpdateVisitedHistory 而不触发 onPageFinished，
 * 所以三种回调都要接，onPageFinished 里还要问一次 location.href。
 */
public class SilentLoginActivity extends Activity {

    private static final String TAG = "SilentLogin";
    private static final String ENTRY = "http://2ndc.ahpu.edu.cn/login_ahpu.jsp";
    /** 超过这个时间还没拿到 yb_uid，就当认证中心也没有会话了。
     *  以前是 20 秒，但真正需要人工登录时，页面会停在认证中心的登录页，
     *  再等下去只是让用户干瞪着转圈——那种情况现在由登录表单探测立刻判失败，
     *  这里的超时只兜「链路卡住」的极端情况。
     *  自动提交要额外走一次表单 POST + CAS 302 + 业务系统建会话，
     *  比单纯的 302 放行慢，所以从 14 秒放到 20 秒。 */
    private static final long TIMEOUT_MS = 20000;
    /** 诊断信息：失败时能看到最后停在哪一步 */
    private static final String DIAG = "erke_silent";

    private WebView web;
    private boolean done;
    /** 这次窗口属于哪一次请求；插件用它丢弃迟到/错位的回传 */
    private int gen = 0;
    private String lastUrl = "";
    /** 本机存着的学工号与密码；为空表示只能等人工 */
    private String autoUser = "";
    private String autoPwd = "";
    /** 自动提交只试一次，失败就立刻交回 JS 去开可见窗口 */
    private boolean autoTried = false;
    /** 本次窗口里见过多少次 login_ahpu.jsp?ticket= 回调；连续两次还拿不到 yb_uid 就是 CAS 回调循环 */
    private int ticketSeen = 0;
    /** 循环后的重建会话重试只做一次，避免来回打 CAS */
    private boolean loopRetried = false;
    /** 提交后轮询结果的次数 */
    private int autoPolls = 0;
    private final Handler handler = new Handler(Looper.getMainLooper());

    private final Runnable timeout = () -> failWith("静默登录超时（最后停在 " + shortUrl(lastUrl) + "）");
    private final Runnable pauseFail = () -> {
        if (!done) failWith("静默登录被打断");
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        if (getIntent() != null) {
            gen = getIntent().getIntExtra("gen", 0);
            autoUser = safe(getIntent().getStringExtra("autoUser"));
            autoPwd = safe(getIntent().getStringExtra("autoPwd"));
        }

        // 全透明、不抢焦点、不做转场动画，避免用户看到闪屏。
        // 注意 alpha 不能用 0：部分 ROM 会把 alpha=0 的 WebView 当成「不可见视图」，
        // 直接暂停渲染与 JS 调度，页面半天不跳转，最后被判超时——
        // 表现就是「静默永远失败，点一下去登录却能秒进」。留 0.02 肉眼看不出来，
        // 但系统仍按可见视图处理，静默成功率能正常。
        getWindow().setBackgroundDrawableResource(android.R.color.transparent);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE);
        getWindow().setDimAmount(0f);

        web = new WebView(this);
        web.setBackgroundColor(Color.TRANSPARENT);
        web.setAlpha(0.02f);
        setContentView(web);

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        s.setUserAgentString(
                "Mozilla/5.0 (Linux; Android 13; Mobile) AppleWebKit/537.36 " +
                "(KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36");

        CookieManager cm = CookieManager.getInstance();
        cm.setAcceptCookie(true);
        cm.setAcceptThirdPartyCookies(web, true);

        web.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
                super.onPageStarted(view, url, favicon);
                note(url);
                checkUrl(url);
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                CookieManager.getInstance().flush();
                note(url);
                if (checkUrl(url)) return;
                // 停在认证中心的登录页 = CASTGC 已经没了，后面必然要人工输密码/拖滑块。
                // 以前这里会一直等到超时（20 秒），用户看到的就是「点了刷新，
                // 卡半天才弹登录界面」。探测到表单就立刻收工，让 JS 侧马上开窗口。
                if (isCasLoginPage(url)) {
                    // 表单可能是异步渲染的，隔一会儿再看几次；都没探到就交给超时
                    handler.postDelayed(() -> probeLoginForm(view), 600);
                    handler.postDelayed(() -> probeLoginForm(view), 1800);
                    handler.postDelayed(() -> probeLoginForm(view), 3600);
                    return;
                }
                // SPA 是 hash 路由，onPageFinished 拿到的 URL 可能还没带上 yb_uid，
                // 直接从页面里问一次当前地址（这是最后那道网）
                try {
                    view.evaluateJavascript(
                        "(function(){try{return location.href}catch(e){return ''}})()",
                        value -> {
                            String href = unquote(value);
                            if (!href.isEmpty()) checkUrl(href);
                        });
                } catch (Throwable ignored) {
                    // JS 被禁用等极端情况，靠超时收尾
                }
            }

            /** hash 变化只走这里，不接就等于漏掉最常见的成功信号 */
            @Override
            public void doUpdateVisitedHistory(WebView view, String url, boolean isReload) {
                super.doUpdateVisitedHistory(view, url, isReload);
                note(url);
                checkUrl(url);
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                if (checkUrl(request.getUrl().toString())) return true;
                return false;
            }

            @Override
            @SuppressWarnings("deprecation")
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                if (checkUrl(url)) return true;
                return false;
            }
        });

        handler.postDelayed(timeout, TIMEOUT_MS);
        web.loadUrl(ENTRY);
    }

    /** 是不是认证中心的登录页（ids/cas/authserver 且路径里有 login） */
    private static boolean isCasLoginPage(String url) {
        if (url == null) return false;
        String u = url.toLowerCase();
        boolean cas = u.contains("ids.ahpu.edu.cn") || u.contains("/cas/") || u.contains("authserver");
        return cas && u.contains("login");
    }

    /**
     * 停在认证中心登录页时怎么处理。
     *
     * 以前这里直接判失败，让 JS 去开可见窗口——理由是「自动提交会卡在滑块上」。
     * 但实测账号密码正确时 CAS **压根不会出滑块**，滑块只在密码错、被风控这类
     * 情况下才冒出来。既然本机就存着学号密码，那就自己填、自己提交：
     * 认证中心会话过期时用户也是无感的，不用再看到一个登录窗口。
     *
     * 只有三种情况才交回 JS 开窗口：没有存密码、密码已知是错的、或者真出了滑块。
     */
    private void probeLoginForm(WebView view) {
        if (done) return;
        try {
            view.evaluateJavascript(STATUS_JS, value -> {
                if (done) return;
                String st = unquote(value);
                if (st.contains("slider")) {
                    failWith("认证中心要滑块验证");
                    return;
                }
                // 提交之后由 checkAuto 负责收尾，这里不再重复判定，
                // 否则「提交成功、页面正在跳转」的那一瞬间会被误判成失败
                if (autoTried) return;
                if (!st.contains("form")) return;
                if (autoUser.isEmpty() || autoPwd.isEmpty()) {
                    failWith("认证中心需要重新登录");
                    return;
                }
                autoTried = true;
                autoSubmit(view, 0);
            });
        } catch (Throwable ignored) {
            // 探测失败就交给超时兜底
        }
    }

    /** 填表 + 提交。表单可能是异步渲染的，最多试三次 */
    private void autoSubmit(WebView view, int attempt) {
        if (done) return;
        String js = AUTO_JS
                .replace("__U__", org.json.JSONObject.quote(autoUser))
                .replace("__P__", org.json.JSONObject.quote(autoPwd));
        try {
            view.evaluateJavascript(js, value -> {
                if (done) return;
                String st = unquote(value);
                if (st.contains("slider")) {
                    failWith("认证中心要滑块验证");
                    return;
                }
                if (st.contains("submitted")) {
                    autoPolls = 0;
                    handler.postDelayed(() -> checkAuto(view), 1100);
                    return;
                }
                if (attempt < 2) {
                    handler.postDelayed(() -> autoSubmit(view, attempt + 1), 800);
                } else {
                    failWith("认证中心需要重新登录");
                }
            });
        } catch (Throwable ignored) {
            // 页面正在销毁等极端情况，靠超时收尾
        }
    }

    /** 提交后看页面给的结果：错误文案 = 密码不对，滑块 = 只能人工 */
    private void checkAuto(WebView view) {
        if (done) return;
        if (autoPolls++ > 7) {
            failWith("自动登录没有成功");
            return;
        }
        try {
            view.evaluateJavascript(STATUS_JS, value -> {
                if (done) return;
                String st = unquote(value);
                if (st.contains("slider")) {
                    failWith("认证中心要滑块验证");
                    return;
                }
                if (st.contains("error")) {
                    markBadPwd();
                    failWith("保存的密码不正确");
                    return;
                }
                handler.postDelayed(() -> checkAuto(view), 900);
            });
        } catch (Throwable ignored) {
            // 同上
        }
    }

    /** 密码不对：记下来，别拿它反复撞 CAS，登录窗口也只预填学号 */
    private void markBadPwd() {
        try {
            Creds.markBad(this, autoUser);
            Creds.markAutoFail(this, autoUser);
        } catch (Throwable ignored) {
            // 记不上只是下次还会再试一次
        }
    }

    private static String safe(String s) {
        return s == null ? "" : s;
    }

    /** 页面状态：slider（有滑块）/ error（有错误文案）/ form（有登录表单）/ 空 */
    private static final String STATUS_JS =
        "(function(){try{" +
        "function vis(el){try{var r=el.getBoundingClientRect();" +
        "return r.width>=2&&r.height>=2}catch(e){return true}}" +
        "var K=['\u7528\u6237\u540d\u6216\u5bc6\u7801','\u5bc6\u7801\u9519\u8bef','\u5bc6\u7801\u4e0d\u6b63\u786e'," +
        "'\u9a8c\u8bc1\u7801\u9519\u8bef','\u8d26\u53f7\u5df2\u88ab\u9501\u5b9a','\u7528\u6237\u4e0d\u5b58\u5728'," +
        "'\u8bf7\u8f93\u5165\u5bc6\u7801','\u5bc6\u7801\u4e0d\u80fd\u4e3a\u7a7a'];" +
        "function hit(t){if(!t)return false;for(var i=0;i<K.length;i++){if(t.indexOf(K[i])>=0)return true}return false}" +
        "function slider(){var ss=['.verify-slider','.slide-verify','.sliderContainer','.nc-container'," +
        "'.geetest_panel','.yidun','.drag-verify','[class*=\"slide-verify\"]','[class*=\"verify-slider\"]'," +
        "'[id*=\"captcha\"]','img[src*=\"captcha\"]'];" +
        "for(var i=0;i<ss.length;i++){var l=document.querySelectorAll(ss[i]);" +
        "for(var k=0;k<l.length;k++){var el=l[k];if(!vis(el))continue;" +
        "var r=el.getBoundingClientRect();if(r.width>=60&&r.height>=18)return true}}return false}" +
        "function err(){var ss=['.login-error','#showErrorTip','.auth_error','.error-msg','.err-tip','#loginError','#msg'];" +
        "for(var i=0;i<ss.length;i++){var l=document.querySelectorAll(ss[i]);" +
        "for(var k=0;k<l.length;k++){var el=l[k];var t=(el.innerText||el.textContent||'').trim();" +
        "if(t&&hit(t)&&vis(el))return t}}" +
        "var b=(document.body?document.body.innerText:'').slice(0,4000);" +
        "if(hit(b))return 'body';return ''}" +
        "if(slider())return 'slider';" +
        "if(err())return 'error';" +
        "var u=document.querySelector('input#username,input[name=username],.login-main .m-account #username');" +
        "var p=document.querySelector('input[type=password]');" +
        "if(u&&p)return 'form';" +
        "return ''}catch(e){return ''}})()";

    /**
     * 填账号密码并提交。
     *
     * 选择器与 CasLoginActivity 的 FILL_JS 同一套：金智 authserver 会把表单克隆一份，
     * `#username` / `#password` 在文档里各有两个，必须优先取真正可见的那个。
     * 提交优先点 `#login_submit`（页面用的是 <a>，没有 submit 事件），
     * 再退到 form.submit()，最后模拟回车。
     */
    private static final String AUTO_JS =
        "(function(){try{" +
        "if(window.__erkeAutoDone)return 'submitted';" +
        "var U=__U__,P=__P__;" +
        "function roots(){var a=[document];try{var fs=document.querySelectorAll('iframe');" +
        "for(var i=0;i<fs.length;i++){try{var d=fs[i].contentDocument;if(d)a.push(d)}catch(e){}}}catch(e){}return a}" +
        "function vis(el){if(!el)return false;try{var r=el.getBoundingClientRect();" +
        "if(r.width<2||r.height<2)return false;var s=window.getComputedStyle(el);" +
        "if(!s||s.visibility==='hidden'||s.display==='none')return false;return true}catch(e){return true}}" +
        "function pick(sel){var rs=roots();for(var i=0;i<rs.length;i++){try{var l=rs[i].querySelectorAll(sel);" +
        "for(var k=0;k<l.length;k++){if(vis(l[k]))return l[k]}}catch(e){}}return null}" +
        "function set(el,v){if(!el||!v)return false;try{var d=Object.getOwnPropertyDescriptor(el.constructor.prototype,'value');" +
        "if(d&&d.set)d.set.call(el,v);else el.value=v}catch(e){try{el.value=v}catch(e2){return false}}" +
        "try{el.dispatchEvent(new Event('input',{bubbles:true}))}catch(e){}" +
        "try{el.dispatchEvent(new Event('change',{bubbles:true}))}catch(e){}return true}" +
        "function slider(){var ss=['.verify-slider','.slide-verify','.sliderContainer','.nc-container'," +
        "'.geetest_panel','.yidun','.drag-verify','[class*=\"slide-verify\"]','[class*=\"verify-slider\"]'," +
        "'[id*=\"captcha\"]','img[src*=\"captcha\"]'];" +
        "for(var i=0;i<ss.length;i++){var l=document.querySelectorAll(ss[i]);" +
        "for(var k=0;k<l.length;k++){var el=l[k];if(!vis(el))continue;" +
        "var r=el.getBoundingClientRect();if(r.width>=60&&r.height>=18)return true}}return false}" +
        "var pw=pick('.login-main .m-account #password')||pick('.m-account #password')||" +
        "pick('#password')||pick('input[type=password]');" +
        "var un=pick('.login-main .m-account #username')||pick('.m-account #username')||" +
        "pick('#username')||pick('input[name=username]');" +
        "if(!pw||!un){try{var a=document.querySelector('#userNameLogin_a');if(a&&vis(a))a.click()}catch(e){}return 'noform'}" +
        "if(slider())return 'slider';" +
        "try{pw.removeAttribute('readonly')}catch(e){}" +
        "set(un,U);set(pw,P);" +
        "var ss=['#login_submit','#login_submit_btn','.login-main .m-account #login_submit'," +
        "'button[type=submit]','input[type=submit]','.login-btn','#loginButton'];" +
        "for(var i=0;i<ss.length;i++){var b=pick(ss[i]);if(b){try{b.click()}catch(e){}" +
        "window.__erkeAutoDone=1;return 'submitted'}}" +
        "try{if(un.form){un.form.submit();window.__erkeAutoDone=1;return 'submitted'}}catch(e){}" +
        "try{var ev=new KeyboardEvent('keydown',{key:'Enter',keyCode:13,which:13,bubbles:true});" +
        "pw.dispatchEvent(ev);window.__erkeAutoDone=1;return 'submitted'}catch(e){}" +
        "return 'noform'}catch(e){return 'noform'}})()";

    private boolean checkUrl(String url) {
        if (done || url == null) return false;
        if (!url.contains("yb_uid=")) return false;
        String uid = query(url, "yb_uid");
        if (uid == null) return false;
        String cookie = collectCookie();
        if (cookie == null) {
            // 已经进到业务页但还没摸到会话票，稍后重试（Cookie 是异步落盘的）
            handler.postDelayed(() -> {
                if (done) return;
                String again = collectCookie();
                if (again != null) finishWith(uid, again, null);
            }, 250);
            return false;
        }
        finishWith(uid, cookie, null);
        return true;
    }

    private void finishWith(String uid, String cookie, String error) {
        if (done) return;
        done = true;
        handler.removeCallbacks(timeout);
        handler.removeCallbacks(pauseFail);
        if (error != null) recordFail(error);
        // 先把结果交回去再退出，避免 Activity 销毁时回调已被清空
        CasLoginPlugin.deliver(uid, cookie, error, null, gen);
        finish();
        overridePendingTransition(0, 0);
    }

    private void failWith(String reason) {
        // 试过自动提交却没成：记一次冷却，避免短时间内反复拿同一份凭据去撞 CAS
        if (autoTried && !autoUser.isEmpty()) {
            try {
                Creds.markAutoFail(this, autoUser);
            } catch (Throwable ignored) {
                // 记不上只是下次还会再试一次
            }
        }
        finishWith(null, null, reason);
    }

    /**
     * 只回传 JSESSIONID，与 CasLoginActivity 保持一致。
     *
     * 取**最后一个**：Cookie 里可能同时存在多个同名 Cookie（不同 path 的历史遗留），
     * 新登录写进去的那个通常排在后面，取第一个很可能拿到已经作废的旧票。
     */
    private String collectCookie() {
        String raw = CookieManager.getInstance().getCookie("http://2ndc.ahpu.edu.cn");
        if (raw == null) return null;
        String hit = null;
        for (String part : raw.split(";")) {
            String kv = part.trim();
            if (kv.startsWith("JSESSIONID=") && kv.length() > "JSESSIONID=".length()) hit = kv;
        }
        return hit;
    }

    private String query(String url, String key) {
        int i = url.indexOf(key + "=");
        if (i < 0) return null;
        int start = i + key.length() + 1;
        int end = url.length();
        for (int k = start; k < url.length(); k++) {
            char c = url.charAt(k);
            if (c == '&' || c == '#' || c == '?' || c == '/') {
                end = k;
                break;
            }
        }
        String v = url.substring(start, end);
        return v.isEmpty() ? null : v;
    }

    private static String unquote(String jsValue) {
        if (jsValue == null) return "";
        String v = jsValue.trim();
        if (v.length() >= 2 && v.charAt(0) == '"' && v.charAt(v.length() - 1) == '"') {
            v = v.substring(1, v.length() - 1);
        }
        if ("null".equals(v)) return "";
        return v.replace("\\/", "/");
    }

    /* ---------------- 诊断：失败时能说清卡在哪 ---------------- */

    private void note(String url) {
        if (url == null) return;
        lastUrl = url;
        // 12-23 抓包 #262/#303：CAS 换到 ST 回到 login_ahpu.jsp?ticket=… 后又 302 回登录页，
        // 再换一张 ST 仍然如此（ticket 校验时 2ndc 的 JSESSIONID 没保住）。
        // 见到第 2 次 ticket 回调先把 2ndc 旧会话丢掉、从头再走一遍；还循环就快速失败。
        if (!done && url.contains("login_ahpu.jsp") && url.contains("ticket=")) {
            ticketSeen++;
            if (ticketSeen >= 2) {
                if (!loopRetried) {
                    loopRetried = true;
                    ticketSeen = 0;
                    retryAfterLoop();
                } else {
                    failWith("统一认证回调循环（ticket 校验未通过），请手动登录一次");
                    return;
                }
            }
        }
        try {
            getSharedPreferences(DIAG, MODE_PRIVATE).edit()
                .putString("lastUrl", shortUrl(url))
                .putLong("at", System.currentTimeMillis())
                .apply();
        } catch (Throwable ignored) {
            // 记不上不影响功能
        }
    }

    /**
     * 清掉 2ndc 的旧 JSESSIONID（只清业务站点，不碰认证中心 CASTGC），
     * 稍后重新从登录入口走一遍，让 login_ahpu.jsp → CAS → 回调 使用同一份新会话。
     */
    private void retryAfterLoop() {
        try {
            CookieManager cm = CookieManager.getInstance();
            cm.setCookie("http://2ndc.ahpu.edu.cn/", "JSESSIONID=; Path=/; Max-Age=0");
            cm.flush();
        } catch (Throwable ignored) {
            // 清不掉也照样重走一次
        }
        handler.postDelayed(() -> {
            if (done) return;
            if (web != null) web.loadUrl(ENTRY);
        }, 350);
    }

    private void recordFail(String reason) {
        try {
            getSharedPreferences(DIAG, MODE_PRIVATE).edit()
                .putString("reason", reason)
                .putString("lastUrl", shortUrl(lastUrl))
                .putLong("at", System.currentTimeMillis())
                .apply();
        } catch (Throwable t) {
            Log.w(TAG, "record fail", t);
        }
    }

    private static String shortUrl(String url) {
        if (url == null || url.isEmpty()) return "（空）";
        String u = url;
        int q = u.indexOf('?');
        if (q > 0) u = u.substring(0, q);
        int h = u.indexOf('#');
        if (h > 0) u = u.substring(0, h);
        return u.length() > 90 ? u.substring(0, 90) + "…" : u;
    }

    @Override
    public void onBackPressed() {
        failWith("静默登录被取消");
    }

    @Override
    protected void onPause() {
        super.onPause();
        // 透明窗口被短暂压到后台是正常的（转场动画、系统弹窗），给一点宽限再判失败
        if (!done) handler.postDelayed(pauseFail, 1500);
    }

    @Override
    protected void onResume() {
        super.onResume();
        handler.removeCallbacks(pauseFail);
    }

    @Override
    protected void onDestroy() {
        handler.removeCallbacks(timeout);
        handler.removeCallbacks(pauseFail);
        if (web != null) {
            web.destroy();
            web = null;
        }
        super.onDestroy();
    }
}
