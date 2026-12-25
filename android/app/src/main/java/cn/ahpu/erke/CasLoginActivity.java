package cn.ahpu.erke;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONObject;

/**
 * 承载学校统一身份认证（CAS）登录的 WebView 容器。
 *
 * 为什么必须用原生 WebView：
 * CAS 登录（含滑块验证码）依赖完整的浏览器环境与第三方 Cookie，
 * Capacitor 的 WebView 无法在跨域导航后回传结果，所以单独开一个 Activity，
 * 监听跳转到 /yb/ 且带 yb_uid 的那一刻，把 uid 与 JSESSIONID 交回插件。
 *
 * v3.20 起多了两件事：
 *   1. 自动填充：打开窗口时带上 prefillUser / prefillPwd，页面加载完注入 JS 填进表单，
 *      用户只剩「拖滑块 + 点登录」两步。
 *   2. 记住密码：注入一段钩子，在用户点登录/按回车时把表单里的学工号与密码
 *      交给原生（ErkeCred.save），下次就能按账号直接填。
 *      只接受 ahpu.edu.cn 域名下的页面调用，避免窗口里跳了别的页面也被读密码。
 */
public class CasLoginActivity extends Activity {

    private static final String ENTRY = "http://2ndc.ahpu.edu.cn/login_ahpu.jsp";
    private WebView web;
    private final Handler ui = new Handler(Looper.getMainLooper());

    private String prefillUser = "";
    private String prefillPwd = "";
    /** 这个账号已知的学工号：登录结果必须落在它上面，否则就是登进了别人 */
    private String expectXh = "";
    /** 这个账号的姓名（只用来把提示条写得让人一眼认得，不参与任何判定） */
    private String expectName = "";
    /** 开窗口前再清一次 Cookie（防 JS 侧清理与开窗之间的竞态） */
    private boolean forceClear = false;
    /** 表单只自动填一次：之后再注入会把用户手改的学号覆盖回预填值 */
    private volatile boolean filledOnce = false;
    /** 自愈路径专用：填完直接提交，用户连「点登录」都不用 */
    private boolean autoSubmit = false;
    private volatile boolean autoSubmitted = false;
    private boolean remember = true;
    /** 这次窗口属于哪一次 JS 调用；回传时带回去，防止迟到结果被交给下一次调用 */
    private int gen = 0;
    /** 本次窗口里用户亲自提交过的学工号（只有它才允许和 uid 绑定） */
    private volatile String submittedUser = null;
    private volatile String pageUrl = "";

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        Intent it = getIntent();
        if (it != null) {
            prefillUser = safe(it.getStringExtra("prefillUser"));
            prefillPwd = safe(it.getStringExtra("prefillPwd"));
            expectXh = safe(it.getStringExtra("expectXh")).trim();
            expectName = safe(it.getStringExtra("expectName")).trim();
            forceClear = it.getBooleanExtra("forceClear", false);
            remember = it.getBooleanExtra("remember", Creds.remember(this));
            autoSubmit = it.getBooleanExtra("autoSubmit", false);
            gen = it.getIntExtra("gen", 0);
        }

        web = new WebView(this);
        setContentView(web);

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setLoadWithOverviewMode(true);
        s.setUseWideViewPort(true);
        s.setSupportZoom(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        s.setUserAgentString(
                "Mozilla/5.0 (Linux; Android 13; Mobile) AppleWebKit/537.36 " +
                "(KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36");

        web.addJavascriptInterface(new Bridge(), "ErkeCred");

        CookieManager cm = CookieManager.getInstance();
        cm.setAcceptCookie(true);
        cm.setAcceptThirdPartyCookies(web, true);

        web.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
                super.onPageStarted(view, url, favicon);
                pageUrl = url == null ? "" : url;
                checkUrl(url);
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                pageUrl = url == null ? "" : url;
                CookieManager.getInstance().flush();
                if (checkUrl(url)) return;
                // 表单可能是异步渲染的，灌一次 + 稍后再灌两次
                inject(view);
                ui.postDelayed(() -> inject(view), 900);
                ui.postDelayed(() -> inject(view), 2600);
            }
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                String url = request.getUrl().toString();
                if (checkUrl(url)) return true;
                return false;
            }

            @Override
            @SuppressWarnings("deprecation")
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                if (checkUrl(url)) return true;
                return false;
            }
        });

        // 开窗口前再抹一次：JS 侧虽然已经调过 clearSession，但那边是异步的，
        // 而 Activity 是紧接着启动的——只要还留着上一个人的 CASTGC，
        // CAS 就会直接放行成那个人，用户连输账号的机会都没有。
        if (forceClear) {
            try {
                cm.setAcceptCookie(true);
                cm.removeAllCookies(null);
                cm.flush();
            } catch (Throwable ignored) {
                // 清不掉也照开，下面 uid 校验会兜住
            }
            ui.postDelayed(() -> {
                try {
                    cm.removeAllCookies(null);
                    cm.flush();
                } catch (Throwable ignored) {
                    // 同上
                }
                web.loadUrl(ENTRY);
            }, 380);
        } else {
            web.loadUrl(ENTRY);
        }
    }

    private static String safe(String s) {
        return s == null ? "" : s;
    }

    /**
     * 页面已渲染出登录表单才注入。
     *
     * **只自动填一次**：CAS 登录失败一次会重渲染一个空表单，
     * 以前每次 onPageFinished 都重新灌预填值，用户改好的学号会被悄悄改回
     * 预填的那个账号 —— 结果就是「明明输的是自己的学号，登进去却是别人」。
     * 现在靠 FILL_JS 的回传值判断是否已经填过，之后只挂「记密码」钩子和顶部提示条。
     */
    private void inject(WebView view) {
        if (view == null) return;
        if (!prefillUser.isEmpty() || !prefillPwd.isEmpty()) {
            if (!filledOnce) {
                String js = FILL_JS
                        .replace("__U__", JSONObject.quote(prefillUser))
                        .replace("__P__", JSONObject.quote(prefillPwd));
                try {
                    view.evaluateJavascript(js, value -> {
                        if (value != null && value.contains("filled")) {
                            filledOnce = true;
                            // 自愈路径：填好就自己提交，账号密码对的话根本不会出滑块
                            if (autoSubmit && !autoSubmitted) {
                                ui.postDelayed(() -> doAutoSubmit(view), 450);
                            }
                        }
                    });
                } catch (Throwable ignored) {
                    // 页面正在销毁等极端情况
                }
            }
        }
        evaluate(view, HOOK_JS);
        if (!expectXh.isEmpty() || !prefillUser.isEmpty()) evaluate(view, hintJs());
    }

    /**
     * 顶部提示条：随时告诉你「现在这个学号框里是谁」。
     *
     * 用户最容易踩的坑就在这儿：认证页会记着上一个人的学号，或者我们预填了
     * 本机保存的那个学号，页面上那一串数字长得都差不多，一眼看不出不是自己。
     * 于是「拖个滑块、输个密码」就登进了别人，App 再提示「进的是另一个账号」，
     * 用户还以为是自己点错了。这条横条把学号直接摆出来，不一致就变红。
     */
    private String hintJs() {
        String who = expectXh.isEmpty() ? prefillUser : expectXh;
        // 有姓名就一起显示：光一串学号，用户根本不知道自己登的是谁
        String label = who.isEmpty()
                ? "请手动输入学号后登录"
                : (expectName.isEmpty() ? who : expectName + "（" + who + "）");
        String normal = who.isEmpty() ? label : "登录账号：" + label;
        return "(function(){if(window.__erkeHint)return 'ok';window.__erkeHint=1;" +
                "var E=" + JSONObject.quote(who) + ",N=" + JSONObject.quote(normal) +
                ",L=" + JSONObject.quote(label) + ";" +
                "function vis(el){try{var r=el.getBoundingClientRect();return r.width>=2&&r.height>=2}catch(e){return true}}" +
                "function box(){var d=document.getElementById('erke-hint');return d}" +
                "function add(){if(box())return;" +
                "try{var d=document.createElement('div');d.id='erke-hint';" +
                "d.style.cssText='position:fixed;left:0;right:0;top:0;z-index:2147483647;" +
                "background:rgba(0,0,0,.82);color:#fff;font:12.5px/1.4 sans-serif;" +
                "padding:7px 10px;text-align:center;pointer-events:none';" +
                "d.textContent=N;(document.body||document.documentElement).appendChild(d)}catch(e){}}" +
                "function nameEl(){var ss=['.login-main .m-account #username','.m-account #username','#username'," +
                "'input[name=username]','input[name=un]'];var ds=[document];" +
                "try{var fs=document.querySelectorAll('iframe');for(var i=0;i<fs.length;i++){" +
                "try{var x=fs[i].contentDocument;if(x)ds.push(x)}catch(e){}}}catch(e){}" +
                "for(var j=0;j<ss.length;j++){for(var k=0;k<ds.length;k++){" +
                "try{var l=ds[k].querySelectorAll(ss[j]);for(var m=0;m<l.length;m++){" +
                "if(vis(l[m])&&(l[m].value||'').length)return l[m]}}catch(e){}}}return null}" +
                "function tick(){try{if(!box())add();var el=nameEl();var d=box();if(!d)return;" +
                "var v=el?(el.value||'').trim():'';" +
                "if(E&&v&&v!==E){d.style.background='#c62828';" +
                "d.textContent='正在用学号 '+v+' 登录，不是'+L;}" +
                "else if(E&&!v){d.style.background='rgba(0,0,0,.82)';" +
                "d.textContent='学号框是空的，请输入 '+E;}" +
                "else{d.style.background='rgba(0,0,0,.82)';d.textContent=N}" +
                "}catch(e){}}" +
                "add();setInterval(tick,1200);" +
                "document.addEventListener('touchstart',function(){try{var d=box();" +
                "if(d&&!E)d.style.display='none'}catch(e){}},true);" +
                "return 'ok'})()";
    }

    private void evaluate(WebView view, String js) {
        try {
            view.evaluateJavascript(js, null);
        } catch (Throwable ignored) {
            // 页面正在销毁等极端情况
        }
    }

    /**
     * 自愈路径：表单填好后直接提交。
     *
     * 只有「会话失效后自动重登」这条路会走到这里（autoSubmit=true），
     * 用户自己点「换个学号」时不会自动提交，否则窗口一开就被登回原账号。
     *
     * 页面上如果已经有滑块，就不提交：那种情况提交也过不去，
     * 直接把人交给用户，让他拖一下更省时间。
     */
    private void doAutoSubmit(WebView view) {
        if (autoSubmitted || view == null) return;
        // 没有密码就别提交：空密码必然被拒，还会多记一次失败
        if (prefillPwd.isEmpty()) return;
        autoSubmitted = true;
        evaluate(view, AUTO_SUBMIT_JS);
    }

    private static final String AUTO_SUBMIT_JS =
        "(function(){try{" +
        "function roots(){var a=[document];try{var fs=document.querySelectorAll('iframe');" +
        "for(var i=0;i<fs.length;i++){try{var d=fs[i].contentDocument;if(d)a.push(d)}catch(e){}}}catch(e){}return a}" +
        "function vis(el){if(!el)return false;try{var r=el.getBoundingClientRect();" +
        "if(r.width<2||r.height<2)return false;var s=window.getComputedStyle(el);" +
        "if(!s||s.visibility==='hidden'||s.display==='none')return false;return true}catch(e){return true}}" +
        "function pick(sel){var rs=roots();for(var i=0;i<rs.length;i++){try{var l=rs[i].querySelectorAll(sel);" +
        "for(var k=0;k<l.length;k++){if(vis(l[k]))return l[k]}}catch(e){}}return null}" +
        "var ss=['.verify-slider','.slide-verify','.sliderContainer','.nc-container','.geetest_panel','.yidun'," +
        "'[class*=\"slide-verify\"]','[class*=\"verify-slider\"]','[id*=\"captcha\"]','img[src*=\"captcha\"]'];" +
        "for(var i=0;i<ss.length;i++){var l=document.querySelectorAll(ss[i]);" +
        "for(var k=0;k<l.length;k++){var el=l[k];if(!vis(el))continue;" +
        "var r=el.getBoundingClientRect();if(r.width>=60&&r.height>=18)return 'slider'}}" +
        "var bs=['#login_submit','#login_submit_btn','.login-main .m-account #login_submit'," +
        "'button[type=submit]','input[type=submit]','.login-btn','#loginButton'];" +
        "for(var i=0;i<bs.length;i++){var b=pick(bs[i]);if(b){try{b.click()}catch(e){}return 'ok'}}" +
        "var un=pick('.login-main .m-account #username')||pick('#username')||pick('input[name=username]');" +
        "try{if(un&&un.form){un.form.submit();return 'ok'}}catch(e){}" +
        "return 'none'}catch(e){return 'none'}})()";

    /**
     * 找输入框并填值。
     *
     * 学校这套是金智 authserver，有个坑：登录方式切换时是
     * `$("#loginViewDiv").html($("#pwdLoginDiv").html())` —— 把表单**克隆**一份放进
     * `.login-main`，于是 `#username` / `#password` 在文档里各有两个（原版还留在
     * display:none 的容器里）。`#username` 直接取会拿到隐藏的那个，填了等于没填。
     * 所以选择器统一加 `.login-main .m-account` 作用域，并且优先取真正可见的元素。
     *
     * 密码框还有 `readonly`（页面自己 1.5 秒后取消，用于阻止浏览器自动填充），
     * 直接写 value 不受它影响；但必须同时 dispatch input/change，页面才认账。
     */
    private static final String FILL_JS =
        "(function(){" +
        "var U=__U__,P=__P__;" +
        "function roots(){var a=[document];" +
        "try{var fs=document.querySelectorAll('iframe');" +
        "for(var i=0;i<fs.length;i++){try{var d=fs[i].contentDocument;if(d)a.push(d)}catch(e){}}}catch(e){}" +
        "return a}" +
        "function vis(el){if(!el)return false;try{var r=el.getBoundingClientRect();" +
        "if(r.width<2||r.height<2)return false;var s=window.getComputedStyle(el);" +
        "if(!s||s.visibility==='hidden'||s.display==='none')return false;return true}catch(e){return true}}" +
        "function pick(sel,needVis){var rs=roots();for(var i=0;i<rs.length;i++){" +
        "try{var list=rs[i].querySelectorAll(sel);for(var k=0;k<list.length;k++){" +
        "var el=list[k];if(!needVis||vis(el))return el}}catch(e){}}return null}" +
        "function set(el,v){if(!el||!v)return false;" +
        "try{var d=Object.getOwnPropertyDescriptor(el.constructor.prototype,'value');" +
        "if(d&&d.set)d.set.call(el,v);else el.value=v}catch(e){try{el.value=v}catch(e2){return false}}" +
        "try{el.dispatchEvent(new Event('input',{bubbles:true}))}catch(e){}" +
        "try{el.dispatchEvent(new Event('change',{bubbles:true}))}catch(e){}" +
        "return true}" +
        "function fill(){" +
        "var pw=pick('.login-main .m-account #password',true)||pick('.m-account #password',true)||" +
        "pick('#password',true)||pick('input[type=password]',true)||pick('input[type=password]',false);" +
        "if(!pw)return false;" +
        "var un=pick('.login-main .m-account #username',true)||pick('.m-account #username',true)||" +
        "pick('#username',true)||pick('input[name=username]',true);" +
        "if(!un){var rs=roots();for(var i=0;i<rs.length&&!un;i++){" +
        "try{var all=rs[i].querySelectorAll('input');for(var k=0;k<all.length;k++){" +
        "var el=all[k];var t=(el.type||'').toLowerCase();if(t!=='text'&&t!=='')continue;" +
        "if(!vis(el))continue;" +
        "var tag=(el.name||'')+(el.id||'')+(el.placeholder||'');" +
        "if(/captcha|code|vcode|\u9a8c\u8bc1/.test(tag))continue;un=el;break}}catch(e){}}}" +
        "if(!un)return false;" +
        "if(window.__erkeFillDone)return true;" +
        "if(U)set(un,U);if(P)set(pw,P);" +
        "window.__erkeFillDone=1;window.__erkeFilled=1;" +
        "return true}" +
        "if(!window.__erkeFilled){var n=0;(function loop(){" +
        "if(fill()){window.__erkeFilled=1;return}" +
        "if(n===1){try{var a=document.querySelector('#userNameLogin_a');" +
        "if(a&&vis(a))a.click()}catch(e){}}" +
        "if(n++<40)setTimeout(loop,400)})()}" +
        "return window.__erkeFilled?'filled':'pending'})()";

    /**
     * 记密码的钩子：只在真的出现密码框（账号密码登录）的页面上起作用。
     * 点登录、按回车、离开页面时读一次表单；再每 1.5 秒兜一次，
     * 因为页面点的是 <a id="login_submit">，不是 submit 事件。
     */
    private static final String HOOK_JS =
        "(function(){if(window.__erkeHook)return 'ok';window.__erkeHook=1;" +
        "function roots(){var a=[document];" +
        "try{var fs=document.querySelectorAll('iframe');" +
        "for(var i=0;i<fs.length;i++){try{var d=fs[i].contentDocument;if(d)a.push(d)}catch(e){}}}catch(e){}" +
        "return a}" +
        "function vis(el){if(!el)return false;try{var r=el.getBoundingClientRect();" +
        "return r.width>=2&&r.height>=2}catch(e){return true}}" +
        "function pick(sel,needVis){var rs=roots();for(var i=0;i<rs.length;i++){" +
        "try{var list=rs[i].querySelectorAll(sel);for(var k=0;k<list.length;k++){" +
        "var el=list[k];if(!needVis||vis(el))return el}}catch(e){}}return null}" +
        "function grab(){try{" +
        "var pw=pick('.login-main .m-account #password',true)||pick('.m-account #password',true)||" +
        "pick('input[type=password]',true)||pick('input[type=password]',false);" +
        "if(!pw||!pw.value)return;" +
        "var un=pick('.login-main .m-account #username',true)||pick('.m-account #username',true)||" +
        "pick('#username',true)||pick('input[name=username]',true);" +
        "if(!un){var rs=roots();for(var i=0;i<rs.length&&!un;i++){" +
        "try{var all=rs[i].querySelectorAll('input[type=text]');for(var k=0;k<all.length;k++){" +
        "var tag=(all[k].name||'')+(all[k].id||'')+(all[k].placeholder||'');" +
        "if(/captcha|code|vcode|\u9a8c\u8bc1/.test(tag))continue;un=all[k];break}}catch(e){}}}" +
        "if(!un)return;var u=(un.value||'').trim(),p=pw.value||'';" +
        "if(u.length<4||p.length<4)return;" +
        "var kk=u+'|'+p;if(window.__erkeLast===kk)return;window.__erkeLast=kk;" +
        "try{if(window.ErkeCred&&window.ErkeCred.save)window.ErkeCred.save(u,p)}catch(e){}" +
        "}catch(e){}}" +
        "document.addEventListener('submit',grab,true);" +
        "document.addEventListener('click',grab,true);" +
        "document.addEventListener('pageshow',grab,true);" +
        "document.addEventListener('keydown',function(e){" +
        "if(e&&(e.key==='Enter'||e.keyCode===13))grab()},true);" +
        "setInterval(grab,1500);" +
        "return 'ok'})()";

    /** JS → 原生：只有学校域名下的页面才允许写密码 */
    private class Bridge {
        @JavascriptInterface
        public void save(String user, String pwd) {
            try {
                if (!trusted(String.valueOf(pageUrl))) return;
                if (user == null || pwd == null) return;
                String u = user.trim();
                if (u.isEmpty() || pwd.isEmpty()) return;
                // 「这次是谁在登录」要记下来，跟开不开记住密码无关：
                // 学号核对靠的就是它，关掉记住密码不该让核对失效。
                submittedUser = u;
                if (!remember) return;
                Creds.save(CasLoginActivity.this, u, pwd);
            } catch (Throwable ignored) {
                // 记不住不影响登录
            }
        }
    }

    private static boolean trusted(String url) {
        if (url == null || url.isEmpty()) return false;
        try {
            String host = Uri.parse(url).getHost();
            return host != null && (host.equals("ahpu.edu.cn") || host.endsWith(".ahpu.edu.cn"));
        } catch (Throwable t) {
            return false;
        }
    }

    /** 命中登录成功回调则回传结果并结束；返回 true 表示已拦截 */
    private boolean checkUrl(String url) {
        if (url == null) return false;
        if (url.contains("yb_uid=")) {
            String uid = query(url, "yb_uid");
            String cookie = collectCookie();
            if (uid != null && cookie != null) {
                String sub = submittedUser == null ? "" : submittedUser.trim();
                // 学号核对：这次提交的学号与账号列表记的不一致，说明多半登进了别人。
                //
                // 这里**不拦**（有人用手机号/身份证号登录，硬拦会把正确的登录挡掉），
                // 只做一件必须做的事：**不绑定**。绑定错了，下次按 uid 取密码就会把
                // 别人的学号密码填进表单，于是「怎么登都是另一个账号」永远绕不出来。
                boolean same = expectXh.isEmpty() || sub.isEmpty() || expectXh.equalsIgnoreCase(sub);
                if (same && !sub.isEmpty()) {
                    Creds.bind(this, uid, sub);
                    // 这次真的登进去了，说明密码是对的：之前记的「密码不对 /
                    // 自动登录失败」全部作废，下次会话过期还能继续自动登。
                    Creds.clearBad(this, sub);
                    Creds.clearAutoFail(this, sub);
                }
                // 把提交的学号一起回传，网页层才能说清「窗口里登的是谁」
                CasLoginPlugin.deliver(uid, cookie, null, sub, gen);
                finish();
                return true;
            }
        }
        return false;
    }

    /**
     * 只回传 JSESSIONID，避免把无关 Cookie 带到业务请求里。
     *
     * 取**最后一条**：同一个域下可能同时存在两个不同 path 的 JSESSIONID
     * （登录链路里换过一次票），先出现的那条往往是已经作废的旧票。
     * 静默登录那条路一直取最后一条，这里取第一条导致「登录成功但立刻又操作受限」，
     * 两边口径必须一致。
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

    @Override
    public void onBackPressed() {
        if (web != null && web.canGoBack()) {
            web.goBack();
            return;
        }
        CasLoginPlugin.deliver(null, null, "已取消登录", null, gen);
        finish();
    }

    @Override
    protected void onDestroy() {
        if (web != null) {
            web.destroy();
            web = null;
        }
        super.onDestroy();
    }
}
