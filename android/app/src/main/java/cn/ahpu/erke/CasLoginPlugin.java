package cn.ahpu.erke;

import android.content.Intent;
import android.os.Handler;
import android.os.Looper;
import android.webkit.CookieManager;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * 原生登录桥：打开 CasLoginActivity，等待其回传 yb_uid 与 JSESSIONID。
 * JS 侧：registerPlugin('CasLogin').login()
 */
@CapacitorPlugin(name = "CasLogin")
public class CasLoginPlugin extends Plugin {

    /** 静默登录最多等这么久；SilentLoginActivity 自身超时是 20 秒（自动提交要多留时间），这里必须留出余量 */
    private static final long SILENT_TIMEOUT_MS = 26000;

    private static volatile PluginCall pending;
    /**
     * 当前 pending 属于哪一次请求。
     *
     * 没有它就会串结果：静默窗口超时后 JS 已经放弃、打开了可见登录窗口，
     * 而那个还没结束的静默窗口这时才拿到结果 —— deliver 只看「有没有 pending」，
     * 于是把静默的结果（可能是别人的 uid）交给了**登录窗口**那次调用，
     * 界面就会显示「登录成了某某」，用户完全不知道自己什么时候登的。
     * 每次请求分配一个自增号，回传时对不上就丢弃。
     */
    private static final AtomicInteger GEN = new AtomicInteger(0);
    private static volatile int pendingGen = 0;
    /** 正在清会话：避免并发调用把 CookieManager 清成半拉子 */
    private static volatile boolean clearing = false;

    @PluginMethod
    public void login(PluginCall call) {
        if (pending != null) {
            // 已有窗口在进行中：只拒绝这一次，不能把 pending 覆盖掉，
            // 否则原来那个 Promise 永远等不到结果
            call.reject("已有登录窗口在进行中");
            return;
        }
        // 自动填充：可以按 uid（账号）或直接给学工号，密码只在原生这边查
        String uid = call.getString("uid", "");
        String user = call.getString("user", "");
        String pwd = call.getString("pwd", "");
        // expectXh 是「这个账号到底是谁」的唯一可信来源（账号列表里记的学工号）。
        // uid→学号的绑定是登录成功时顺手记的，可能旧了、也可能曾绑错人；
        // 照它填密码就会**用别人的账号登进别人那里**，这正是「怎么登都是另一个账号」的成因。
        String expectXh = call.getString("expectXh", "");
        String expect = expectXh == null ? "" : expectXh.trim();
        // 姓名只用于顶部提示条：「将登录：陈帆（3261009121）」比一串数字好认
        String expectName = call.getString("expectName", "");
        boolean forceClear = Boolean.TRUE.equals(call.getBoolean("forceClear", false));

        String[] hit = null;
        if (uid != null && !uid.isEmpty()) hit = Creds.forUid(getContext(), uid);
        if (hit == null && user != null && !user.isEmpty()) hit = Creds.forUser(getContext(), user);

        String fillUser = hit != null ? hit[0] : (user == null ? "" : user);
        String fillPwd = hit != null ? hit[1] : "";
        if (!expect.isEmpty()) {
            // 学号以账号列表为准；密码只在确认是同一个学号时才填
            fillUser = expect;
            if (hit == null || !expect.equalsIgnoreCase(hit[0].trim())) fillPwd = "";
        }
        // 认证中心已经明确说过这个密码不对：只预填学号，密码让用户自己重输。
        // 否则每次打开窗口都填一遍旧密码，用户点一下登录就撞一次失败次数。
        if (hit != null && Creds.bad(getContext(), hit[0])) fillPwd = "";
        // 只有「自愈」这条路才自动提交（窗口一开就自己登进去）。
        // 用户自己点「换个学号 / 添加账号」时绝不能这么做——那会立刻登回原账号，
        // 用户想换人的动作就白做了。
        boolean autoSubmit = Boolean.TRUE.equals(call.getBoolean("autoSubmit", false));

        pending = call;
        pendingGen = GEN.incrementAndGet();
        try {
            Intent i = new Intent(getContext(), CasLoginActivity.class);
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            i.putExtra("gen", pendingGen);
            i.putExtra("prefillUser", fillUser == null ? "" : fillUser);
            i.putExtra("prefillPwd", fillPwd == null ? "" : fillPwd);
            i.putExtra("expectXh", expect);
            i.putExtra("expectName", expectName == null ? "" : expectName.trim());
            i.putExtra("forceClear", forceClear);
            i.putExtra("remember", Creds.remember(getContext()));
            i.putExtra("autoSubmit", autoSubmit);
            getContext().startActivity(i);
        } catch (Exception e) {
            pending = null;
            call.reject("无法打开登录窗口：" + (e.getMessage() == null ? "未知原因" : e.getMessage()));
        }
    }

    /**
     * 把 CAS 的 CASTGC 交给 JS。
     *
     * 为什么需要：教务和请假都不认二课的 JSESSIONID，而是拿 CAS 的 TGT 去各自换票
     * （文档 2.5：只要 CASTGC 没过期，就能为任意业务系统换票，不用密码）。
     * 登录窗口跑在 WebView 里，CASTGC 落在 WebView 的 CookieManager，这里读出来。
     */
    @PluginMethod
    public void castgc(PluginCall call) {
        try {
            // 登录窗口走的是 http://ids.ahpu.edu.cn，CASTGC 是那边下发的 HttpOnly Cookie；
            // 不同系统版本的 CookieManager 对跨协议取 Cookie 表现不一致，几个入口都探一遍
            String raw = "";
            String hit = "";
            String[] probes = {
                "https://ids.ahpu.edu.cn/authserver/",
                "http://ids.ahpu.edu.cn/authserver/",
                "http://ids.ahpu.edu.cn/"
            };
            for (String probe : probes) {
                String c = CookieManager.getInstance().getCookie(probe);
                if (c == null || c.isEmpty()) continue;
                if (raw.isEmpty()) raw = c;
                for (String part : c.split(";")) {
                    String t = part.trim();
                    if (t.startsWith("CASTGC=")) {
                        hit = t.substring("CASTGC=".length());
                        raw = c;
                        break;
                    }
                }
                if (!hit.isEmpty()) break;
            }
            JSObject ret = new JSObject();
            ret.put("castgc", hit);
            ret.put("cookie", raw == null ? "" : raw);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("读取 CASTGC 失败：" + e.getMessage());
        }
    }

    /** 已保存的学工号列表（不含密码），供登录页做「选账号自动填充」 */
    @PluginMethod
    public void creds(PluginCall call) {
        JSArray arr = new JSArray();
        List<Creds.Entry> items = Creds.list(getContext());
        for (Creds.Entry e : items) {
            JSObject o = new JSObject();
            o.put("user", e.user);
            o.put("uid", e.uid);
            o.put("at", e.at);
            arr.put(o);
        }
        JSObject ret = new JSObject();
        ret.put("items", arr);
        ret.put("remember", Creds.remember(getContext()));
        call.resolve(ret);
    }

    /** 忘掉某个学工号的密码 */
    @PluginMethod
    public void forget(PluginCall call) {
        String user = call.getString("user", "");
        if (user != null && !user.isEmpty()) Creds.forget(getContext(), user);
        call.resolve();
    }

    /** 删除账号时调用：连 uid 绑定一起断掉 */
    @PluginMethod
    public void forgetUid(PluginCall call) {
        String uid = call.getString("uid", "");
        if (uid != null && !uid.isEmpty()) Creds.forgetUid(getContext(), uid);
        call.resolve();
    }

    /**
     * 网页层确认「同一个学号、换了 uid」之后补充绑定。
     *
     * 这种迁移发生在登录成功之后：checkUrl 里按 expectXh 比对时 uid 还是旧口径，
     * 没绑上；迁移完成后由 JS 补一句，下次按新 uid 打开窗口才能预填。
     */
    @PluginMethod
    public void bindUid(PluginCall call) {
        String uid = call.getString("uid", "");
        String user = call.getString("user", "");
        if (uid != null && !uid.isEmpty() && user != null && !user.trim().isEmpty()) {
            Creds.bind(getContext(), uid, user.trim());
        }
        call.resolve();
    }

    /** 清空所有已保存的密码 */
    @PluginMethod
    public void clearCreds(PluginCall call) {
        Creds.clearAll(getContext());
        call.resolve();
    }

    @PluginMethod
    public void setRemember(PluginCall call) {
        Creds.setRemember(getContext(), call.getBoolean("on", true));
        call.resolve();
    }

    /**
     * 静默重新登录：地址栏都不出现，靠认证中心的 CASTGC 直接换一张新会话票。
     *
     * v3.20.5 起多了第二种情形：CASTGC 也没了、页面停在认证中心登录页时，
     * 只要本机存着这个账号的学号密码，就**自己填、自己提交**。
     * 账号密码正确时 CAS 不会出滑块（滑块只在密码错/风控时才有），
     * 所以这条路上用户同样是全程无感的——不再「卡半天弹一个登录窗」。
     */
    @PluginMethod
    public void silent(PluginCall call) {
        if (pending != null) {
            call.reject("已有登录窗口在进行中");
            return;
        }
        // 自动提交用的凭据：只在这个 uid 记住的学号与账号列表里的学号一致时才会给出，
        // 否则就是「拿别人的密码登别人」——那比登不上更糟。
        String uid = call.getString("uid", "");
        String expectXh = call.getString("expectXh", "");
        String expect = expectXh == null ? "" : expectXh.trim();
        String autoUser = "";
        String autoPwd = "";
        if (uid != null && !uid.isEmpty()) {
            String[] hit = Creds.forUid(getContext(), uid);
            if (hit != null) {
                boolean sameXh = expect.isEmpty() || expect.equalsIgnoreCase(hit[0].trim());
                boolean usable = sameXh
                        && !Creds.bad(getContext(), hit[0])
                        && !Creds.autoBlocked(getContext(), hit[0]);
                if (usable) {
                    autoUser = hit[0];
                    autoPwd = hit[1];
                }
            }
        }

        pending = call;
        pendingGen = GEN.incrementAndGet();
        final int gen = pendingGen;
        try {
            Intent i = new Intent(getContext(), SilentLoginActivity.class);
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_NO_ANIMATION);
            i.putExtra("gen", gen);
            i.putExtra("autoUser", autoUser);
            i.putExtra("autoPwd", autoPwd);
            getContext().startActivity(i);
        } catch (Exception e) {
            pending = null;
            call.reject("无法启动静默登录：" + (e.getMessage() == null ? "未知原因" : e.getMessage()));
            return;
        }
        // 系统可能静默拦掉后台启动 Activity——不抛异常，但窗口根本没创建，
        // 那样 deliver 永远等不到，JS 侧 await 会一直挂着（界面就卡在加载中）。
        // 兜一层超时，比让调用方无限等待好。超时号对不上说明这次早就完成了，别误伤下一次。
        final PluginCall once = call;
        new Handler(Looper.getMainLooper()).postDelayed(() -> {
            if (pending == once && pendingGen == gen) {
                pending = null;
                once.reject("静默登录没有响应");
            }
        }, SILENT_TIMEOUT_MS);
    }

    /**
     * 清掉 WebView 里的登录会话。
     *
     * CAS 是单点登录：只要认证中心（ids.ahpu.edu.cn）的 CASTGC 还在，
     * 再打开登录页会被直接放行成上一个人，用户没有机会换账号。
     *
     * 关键在「等到真的清干净再返回」：`removeAllCookies` 是**异步**的，
     * 调用完立刻开窗口，Cookie 桶里可能还留着上一个人的 CASTGC，
     * 于是窗口一闪就被放行成别人 —— 用户看到的就是「点了登录，进的还是另一个账号」。
     * 这里清两轮 + 轮询确认，必要时让 Activity 再清一次（forceClear）。
     */
    @PluginMethod
    public void clearSession(PluginCall call) {
        final PluginCall once = call;
        if (clearing) {
            // 已经有一轮在清：直接告诉调用方「已处理」，别叠加
            JSObject ret = new JSObject();
            ret.put("clean", true);
            call.resolve(ret);
            return;
        }
        clearing = true;
        try {
            CookieManager cm = CookieManager.getInstance();
            cm.setAcceptCookie(true);
            wipeCookies(cm);
            // 绝对不能调 WebStorage.deleteAllData()：
            // 它删的是**整个 App 的 WebView localStorage**，账号、收藏、设置、
            // 提醒、成绩单缓存全在里面。以前每清一次登录态就把用户收藏清空一次，
            // 表现正是「切个账号/重登一下，收藏就莫名其妙全没了」。
            // 认证中心的登录态只存在 Cookie（CASTGC）里，清 Cookie 就够了。
            cm.flush();
        } catch (Exception e) {
            clearing = false;
            call.reject("清理登录状态失败：" + e.getMessage());
            return;
        }

        final Handler ui = new Handler(Looper.getMainLooper());
        ui.postDelayed(() -> {
            boolean clean;
            try {
                CookieManager cm = CookieManager.getInstance();
                wipeCookies(cm);
                cm.flush();
                clean = cookieGone(cm);
            } catch (Throwable t) {
                clean = false;
            }
            clearing = false;
            JSObject ret = new JSObject();
            ret.put("clean", clean);
            once.resolve(ret);
        }, 420);
    }

    private static void wipeCookies(CookieManager cm) {
        try {
            cm.removeSessionCookies(null);
        } catch (Throwable ignored) {
            // 老版本 WebView 没有这个方法
        }
        try {
            cm.removeAllCookies(null);
        } catch (Throwable ignored) {
            // 继续用下一轮兜
        }
    }

    private static boolean cookieGone(CookieManager cm) {
        try {
            String a = cm.getCookie("http://ids.ahpu.edu.cn");
            String b = cm.getCookie("http://2ndc.ahpu.edu.cn");
            return blank(a) && blank(b);
        } catch (Throwable t) {
            return true;
        }
    }

    private static boolean blank(String s) {
        return s == null || s.trim().isEmpty();
    }

    /** 由 CasLoginActivity 调用，把结果交回 JS Promise */
    public static void deliver(String uid, String cookie, String error) {
        deliver(uid, cookie, error, null, 0);
    }

    /**
     * @param user 这次在窗口里提交的学工号（可能为空）。
     *             网页层用它说清「登进来的到底是谁」——只靠 uid 的尾号，
     *             用户根本不知道自己被登成了哪个账号。
     * @param gen  发起这次窗口时分配的请求号；0 表示不校验（旧调用）。
     *             迟到窗口的回传会因对不上而被丢弃，绝不会交给下一次调用。
     */
    public static void deliver(String uid, String cookie, String error, String user, int gen) {
        PluginCall call = pending;
        if (call == null) return;
        // 这不是当前那次请求的结果：静默窗口超时后才回来、或用户关掉旧窗口，都走这里
        if (gen != 0 && gen != pendingGen) return;
        pending = null;
        if (error != null || uid == null || cookie == null) {
            call.reject(error == null ? "登录未完成" : error);
            return;
        }
        JSObject ret = new JSObject();
        ret.put("uid", uid);
        ret.put("cookie", cookie);
        if (user != null && !user.isEmpty()) ret.put("user", user);
        call.resolve(ret);
    }

    @Override
    protected void handleOnDestroy() {
        // Activity 销毁时若仍有未完成的调用，避免 Promise 永久挂起
        if (pending != null) {
            PluginCall call = pending;
            pending = null;
            call.reject("登录窗口已关闭");
        }
        super.handleOnDestroy();
    }
}
