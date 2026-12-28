package cn.ahpu.erke;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;
import android.util.Log;

import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.SocketTimeoutException;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.locks.ReentrantLock;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * 新活动推送的执行者。
 *
 * 判定思路就是"上次的快照 vs 这次的快照，差异推给你"：
 *   1. 拉两路列表（缺一不可）
 *      - 可报名（type=3）：当前还能报名的全量
 *      - 最新发布（type=0，按发布时间倒序）：用来发现"报名还没开始"的活动，
 *        顺手也给 type=3 那些字段残缺的条目补上校区/面向对象/学时
 *   2. 合成候选集，每条带上状态：u=即将可报名 / e=可报名
 *   3. 和 SP 里上一次的快照（acid → 名称/级别/时间/学时/状态）逐条对比
 *   4. 差异分三种，都值得通知：
 *      - 候选里新出现的「可报名」→ 新活动
 *      - 候选里新出现的「即将可报名」→ 即将可报名（什么时候开抢）
 *      - 上次是即将、这次变成可报名 → 开始报名（这条最值钱，等于开抢提醒）
 *
 * 两个坑（v3.20 修复）：
 *   - type=3 不返回 xq/mxdx/hdxs，org.json 的 optString 会把 JSON null 变成字符串
 *     "null"，于是每条都被判成"别的校区"而全部过滤掉。这里统一走 s()，把
 *     null / "null" / "" 都当作"不限"，与前端 filterActivities 的 `a.xq || '全部'` 对齐。
 *   - 首次运行、或筛选条件变了，只记基线不推送（否则一装 App 就被几十条历史活动
 *     轰炸）。但为了不让"刚改完设置就静默一整轮"，发布时间在最近 2 小时内的仍然推。
 */
public class NewActReceiver extends BroadcastReceiver {

    private static final String TAG = "NewAct";
    private static final String HOST = "http://2ndc.ahpu.edu.cn";
    private static final String UA =
        "Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36";
    /**
     * 渠道 id 升到 v2：Android 的渠道一旦创建，代码再改 importance 就不再生效。
     * 上一版渠道在系统里被调成"无声/不横幅"的话永远救不回来，换个新 id 才能
     * 以 HIGH 重新创建（删掉旧渠道，免得设置里出现两个「新活动」）。
     */
    static final String CHANNEL = "new_activity_v2";
    private static final String CHANNEL_OLD = "new_activity";
    /** 一次最多发几条独立通知，剩下的合成一条提示，避免刷屏 */
    private static final int MAX_NOTICES = 3;
    /** 快照保留多少条：两路各 50，留 400 足够覆盖 */
    private static final int SNAP_LIMIT = 400;
    /** 后端每页实际返回 50 条，参数只作提示 */
    private static final int PAGE_SIZE = 50;
    /** 单次检查最多翻多少页（可报名 10 页≈500 条，最新发布 4 页≈200 条） */
    private static final int MAX_REG_PAGES = 10;
    private static final int MAX_NEW_PAGES = 4;
    /** 翻页总时间预算，广播接收器不能无限跑 */
    private static final long PAGES_BUDGET_MS = 25_000L;
    /** 推送历史保留最近多少条 */
    private static final int HISTORY_LIMIT = 30;
    /** 建基线时"多新才算新"：最近 2 小时发布的仍然推 */
    private static final long FRESH_MS = 2 * 3600_000L;

    private static final Pattern COLLEGE = Pattern.compile("[\u4e00-\u9fa5]{2,10}学院");

    /** 错误分类：只有明确的会话失效才算 Expired；权限、网络、接口异常各自归类 */
    private static final int ERR_NONE = 0;
    private static final int ERR_AUTH = 1;
    private static final int ERR_DENIED = 2;
    private static final int ERR_NETWORK = 3;
    private static final int ERR_API = 4;
    private static final int ERR_TIMEOUT = 5;

    /** 前台/后台共用的会话门：并发只跑一份，切换账号丢弃旧结果，暂停态不反复请求 */
    private static final ActivitySession<ScanData> GATE = new ActivitySession<>();
    /** 只让一份检查（含后续快照/通知处理）执行；并发调用直接返回 IN_PROGRESS */
    private static final ReentrantLock CHECK_LOCK = new ReentrantLock();
    private static final Object SESSION_LOCK = new Object();
    private static volatile String boundSig = "";
    private static volatile PendingCommit pendingCommit;
    private static volatile String lastReadError = "";
    private static volatile boolean renewAttempted = false;

    private static final class ScanData {
        final List<Cand> hits;
        final long at;
        ScanData(List<Cand> hits, long at) {
            this.hits = hits;
            this.at = at;
        }
    }

    private static final class PendingCommit {
        final String subject;
        final ActivitySession.Status status;
        final ScanData data;
        PendingCommit(String subject, ActivitySession.Status status, ScanData data) {
            this.subject = subject;
            this.status = status;
            this.data = data;
        }
    }

    public static final class Result {
        public int found;
        public int total;
        public String msg = "";
        /** 结构化状态（ActivitySession.Status 名字） */
        public String status = "OK";
        /** 登录失效/身份不一致：暂停后台提醒，等用户重新认证 */
        public boolean needLogin;
        public boolean ok;
    }

    @Override
    public void onReceive(Context context, Intent intent) {
        String action = intent == null ? null : intent.getAction();
        final Context app = context.getApplicationContext();

        if (Intent.ACTION_BOOT_COMPLETED.equals(action)
            || Intent.ACTION_MY_PACKAGE_REPLACED.equals(action)) {
            NewActPlugin.rescheduleIfOn(app);
            return;
        }
        if (!NewActPlugin.ACTION_CHECK.equals(action)) return;

        final PendingResult pending = goAsync();
        new Thread(() -> {
            try {
                runCheck(app);
            } catch (Exception e) {
                Log.w(TAG, "check failed", e);
            } finally {
                // 无论成功失败都把下一次排上，否则一次网络抖动就永久停摆
                try {
                    JSONObject cfg = NewActPlugin.loadConfig(app);
                    if (cfg != null && cfg.optBoolean("on", false)) {
                        NewActPlugin.scheduleNext(app, cfg.optInt("minutes", 30));
                    }
                } catch (Exception ignored) {
                    // 排不上就等下次打开 App（前台会重新 configure）
                }
                pending.finish();
            }
        }).start();
    }

    /* ---------------- 主流程 ---------------- */

    static Result runCheck(Context ctx) {
        if (!CHECK_LOCK.tryLock()) {
            Result r = new Result();
            r.status = ActivitySession.Status.IN_PROGRESS.name();
            r.msg = "已有检查正在进行";
            return r;
        }
        try {
            return doCheck(ctx);
        } finally {
            CHECK_LOCK.unlock();
        }
    }

    private static Result doCheck(Context ctx) {
        Result res = new Result();
        JSONObject cfg = NewActPlugin.loadConfig(ctx);
        if (cfg == null) {
            res.status = ActivitySession.Status.SIGNED_OUT.name();
            res.msg = "还没配置";
            return res;
        }
        String uid = s(cfg, "uid");
        String cookie = s(cfg, "cookie");
        if (!cfg.optBoolean("on", false) || uid.isEmpty() || cookie.isEmpty()) {
            res.status = ActivitySession.Status.SIGNED_OUT.name();
            res.msg = "推送未开启";
            return res;
        }

        // 持久化的暂停状态：上次明确需要重新登录/身份不一致，不自动反复请求，等用户重新认证
        JSONObject prevState = loadStateObject(NewActPlugin.prefs(ctx));
        boolean pausedPrev = prevState != null && prevState.optBoolean("needLogin", false);
        String pausedUid = prevState == null ? "" : prevState.optString("pausedUid", "");
        if (pausedPrev && (pausedUid.isEmpty() || pausedUid.equals(uid))) {
            String ps = prevState.optString("pausedStatus", "NEED_LOGIN");
            if (!"WRONG_ACCOUNT".equals(ps)) ps = "NEED_LOGIN";
            res.status = ps;
            res.needLogin = true;
            res.ok = false;
            res.msg = "WRONG_ACCOUNT".equals(ps)
                ? "续期后的账号不一致，已暂停；请重新登录后恢复"
                : "活动提醒已暂停，请重新登录后恢复";
            return res;
        }

        bindSession(ctx, uid, cookie);
        pendingCommit = null;
        lastReadError = "";
        renewAttempted = false;

        ActivitySession.Status st = GATE.check(SINK);
        PendingCommit pc = pendingCommit;
        pendingCommit = null;

        res.status = st.name();
        res.needLogin = st == ActivitySession.Status.NEED_LOGIN
            || st == ActivitySession.Status.WRONG_ACCOUNT;
        res.ok = st == ActivitySession.Status.OK || st == ActivitySession.Status.RENEWED;

        if (st == ActivitySession.Status.IN_PROGRESS || st == ActivitySession.Status.DISCARDED) {
            res.msg = messageFor(st, "");
            return res;
        }

        if (st == ActivitySession.Status.OK || st == ActivitySession.Status.RENEWED) {
            if (pc != null && pc.data != null) {
                applySuccess(ctx, cfg, uid, cookie, st, pc.data, res);
            } else {
                res.msg = messageFor(st, "");
                saveState(ctx, st.name(), 0, 0, res.msg, false, false, uid);
            }
            return res;
        }

        // 失败分类：只有 NEED_LOGIN / WRONG_ACCOUNT 暂停并提示一次，其余保留旧快照稍后重试
        String msg = messageFor(st, lastReadError);
        res.msg = msg;
        res.found = 0;
        res.total = 0;
        boolean pause = res.needLogin;
        if (pause && !pausedPrev) {
            notifyAuthExpired(ctx, st == ActivitySession.Status.WRONG_ACCOUNT);
        }
        saveState(ctx, st.name(), 0, 0, msg, pause, renewAttempted, uid);
        return res;
    }

    private static final ActivitySession.Sink<ScanData> SINK =
        new ActivitySession.Sink<ScanData>() {
            @Override
            public void commit(String subject, ActivitySession.Status status, ScanData data) {
                pendingCommit = new PendingCommit(subject, status, data);
            }
        };

    /** 只读数据源：拉两路列表、分类错误、按筛选命中；不做快照/通知/写操作 */
    private static final class PushSource implements ActivitySession.Source<ScanData> {
        private final Context app;
        private final String uid;
        private final String cookie;

        PushSource(Context app, String uid, String cookie) {
            this.app = app.getApplicationContext();
            this.uid = uid;
            this.cookie = cookie;
        }

        @Override
        public String subject() {
            return "yb:" + uid;
        }

        @Override
        public ScanData readActivities() throws IOException {
            JSONObject cfg = NewActPlugin.loadConfig(app);
            if (cfg == null) throw fail(new IOException("推送未配置"));
            if (!cfg.optBoolean("on", false)) throw fail(new IOException("推送未开启"));

            long now = System.currentTimeMillis();
            long deadline = now + PAGES_BUDGET_MS;
            Fetched regF = fetchPages(uid, cookie, 3, MAX_REG_PAGES, deadline);
            Fetched newF = fetchPages(uid, cookie, 0, MAX_NEW_PAGES, deadline);
            // 任一列表不完整（超时/失败）都不参与快照对比，保留上一次完整结果
            if (regF.items == null || !regF.complete) throw failureOf(regF);
            if (newF.items == null || !newF.complete) throw failureOf(newF);

            Map<String, Cand> cands = buildCandidates(regF.items, newF.items, now);
            List<Cand> hits = new ArrayList<>();
            for (Cand c : cands.values()) {
                if (matched(c, cfg)) hits.add(c);
            }
            return new ScanData(hits, now);
        }

        @Override
        public ActivitySession.Source<ScanData> renewAuthorized() throws IOException {
            // 学校 CAS 未提供官方后台续期接口：不在这里弹 WebView、不伪造续期
            renewAttempted = true;
            throw new ActivitySession.UserRequired();
        }
    }

    private static IOException fail(IOException e) {
        lastReadError = e.getMessage() == null ? "" : e.getMessage();
        return e;
    }

    private static IOException failureOf(Fetched f) {
        String msg = f.err == null || f.err.isEmpty() ? "网络不可用" : f.err;
        lastReadError = msg;
        if (f.errKind == ERR_AUTH) return new ActivitySession.Expired();
        if (f.errKind == ERR_DENIED) return new ActivitySession.Denied();
        return new IOException(msg);
    }

    static void bindSession(Context ctx, String uid, String cookie) {
        if (uid == null || uid.isEmpty() || cookie == null || cookie.isEmpty()) {
            logoutSession();
            return;
        }
        final Context app = ctx.getApplicationContext();
        String sig = uid + "|" + cookie;
        synchronized (SESSION_LOCK) {
            if (sig.equals(boundSig)) return;
            GATE.bind(new PushSource(app, uid, cookie));
            boundSig = sig;
        }
    }

    static void logoutSession() {
        synchronized (SESSION_LOCK) {
            GATE.logout();
            boundSig = "";
        }
    }

    /** 用户主动恢复（重新认证成功）：清暂停、重建会话门（即使 cookie 字符串恰好没变） */
    static void resetSession(Context ctx) {
        clearPaused(ctx);
        logoutSession();
        JSONObject cfg = NewActPlugin.loadConfig(ctx);
        if (cfg != null && cfg.optBoolean("on", false)) {
            String uid = s(cfg, "uid");
            String cookie = s(cfg, "cookie");
            if (!uid.isEmpty() && !cookie.isEmpty()) bindSession(ctx, uid, cookie);
        }
    }

    /** 登录成功/切号/改用新 cookie 后清除暂停状态与失败计数（不抹掉历史记录） */
    static void clearPaused(Context ctx) {
        try {
            SharedPreferences sp = NewActPlugin.prefs(ctx);
            JSONObject st = loadStateObject(sp);
            if (st == null) return;
            st.put("needLogin", false);
            st.put("pausedUid", "");
            st.put("pausedStatus", "");
            st.put("failCount", 0);
            sp.edit().putString(NewActPlugin.STATE, st.toString()).apply();
        } catch (Exception ignored) {
            // 诊断信息写不进去不影响功能
        }
    }

    private static void applySuccess(Context ctx, JSONObject cfg, String uid, String cookie,
                                     ActivitySession.Status st, ScanData data, Result res) {
        long now = data.at;
        List<Cand> hits = data.hits;
        SharedPreferences sp = NewActPlugin.prefs(ctx);
        String uidKey = "snap_" + uid;
        String fkKey = "fk_" + uid;
        String fk = fingerprint(uid, cfg);
        JSONObject old = readSnap(sp, uidKey);
        boolean firstTime = old == null || !fk.equals(sp.getString(fkKey, ""));

        // 差异：新增的可报名 / 新增的即将报名 / 从即将变成开始报名
        List<Cand> push = new ArrayList<>();
        if (firstTime) {
            // 建基线不轰炸，但最近 2 小时发布的还是要推，免得"刚开开关什么都等不到"
            for (Cand c : hits) {
                if (c.pubMs > 0 && now - c.pubMs <= FRESH_MS) push.add(c);
            }
        } else {
            for (Cand c : hits) {
                JSONObject prev = old.optJSONObject(c.acid);
                if (prev == null) {
                    push.add(c);
                } else if ("u".equals(s(prev, "st")) && "e".equals(c.state)) {
                    c.kind = Cand.KIND_GO;
                    push.add(c);
                }
            }
        }

        res.total = hits.size();
        res.ok = true;
        res.needLogin = false;

        if (push.isEmpty()) {
            saveSnap(sp, uidKey, fkKey, fk, hits, old, null);
            res.msg = summary(hits.size(), 0, firstTime);
            saveState(ctx, st.name(), 0, hits.size(), res.msg, false, false, uid);
            return;
        }

        // 通知发不出去（权限被关 / 渠道被关）时不记账，下一轮仍会被当成新增，授权后补推
        ensureChannel(ctx);
        String blocked = notifyBlocker(ctx);
        if (!blocked.isEmpty()) {
            Set<String> keep = new HashSet<>();
            for (Cand c : push) keep.add(c.acid);
            saveSnap(sp, uidKey, fkKey, fk, hits, old, keep);
            res.msg = "有 " + push.size() + " 个新活动，但" + blocked + "，已保留待通知";
            saveState(ctx, st.name(), 0, hits.size(), res.msg, false, false, uid);
            return;
        }

        // 先发通知：只有真正提交成功的活动才写进快照，失败的下轮重试
        Set<String> failed = notifyAll(ctx, uid, cookie, push);
        Set<String> keepOld = new HashSet<>();
        for (Cand c : push) {
            if (failed.contains(c.acid)) keepOld.add(c.acid);
        }
        saveSnap(sp, uidKey, fkKey, fk, hits, old, keepOld);

        int sent = push.size() - failed.size();
        if (sent < 0) sent = 0;
        res.found = sent;
        if (failed.isEmpty()) {
            res.msg = summary(hits.size(), push.size(), firstTime);
        } else if (sent == 0) {
            res.msg = "有 " + push.size() + " 个新活动，但通知发送失败，已保留待重试";
        } else {
            res.msg = "新增 " + sent + " 个（" + failed.size() + " 个通知失败，已保留待重试）";
        }
        saveState(ctx, st.name(), sent, hits.size(), res.msg, false, false, uid);
    }

    private static String messageFor(ActivitySession.Status st, String detail) {
        switch (st) {
            case OK:
            case RENEWED:
                return detail == null || detail.isEmpty() ? "检查完成" : detail;
            case RETRY_LATER:
                return detail == null || detail.isEmpty()
                    ? "网络暂时不可用，保留上次结果，稍后重试" : detail;
            case FORBIDDEN:
                return "当前账号无权访问活动列表，稍后重试";
            case NEED_LOGIN:
                return "登录已失效，需要重新登录后恢复";
            case WRONG_ACCOUNT:
                return "续期后的账号不一致，已暂停；请重新登录后恢复";
            case SIGNED_OUT:
                return "尚未登录或推送未开启";
            case IN_PROGRESS:
                return "已有检查正在进行";
            case DISCARDED:
                return "账号已切换，已忽略旧结果";
            default:
                return "未能确认检查结果";
        }
    }

    /** 通知发不出去的阻塞原因；空串表示可以正常发 */
    private static String notifyBlocker(Context ctx) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                if (!NotificationManagerCompat.from(ctx).areNotificationsEnabled()) return "通知权限没开";
            }
        } catch (Exception ignored) {
            // 查不出来按能发处理
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            try {
                NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
                if (nm != null) {
                    NotificationChannel ch = nm.getNotificationChannel(CHANNEL);
                    if (ch != null && ch.getImportance() == NotificationManager.IMPORTANCE_NONE) {
                        return "「新活动」通知类别被关闭";
                    }
                }
            } catch (Exception ignored) {
                // 渠道查不到不拦
            }
        }
        return "";
    }

    /** 后台登录失效时提醒一次（进入暂停时只发一次，不每轮刷屏） */
    private static void notifyAuthExpired(Context ctx, boolean wrongAccount) {
        try {
            ensureChannel(ctx);
            if (!notifyBlocker(ctx).isEmpty()) return;
            NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;
            post(nm, ctx, "auth-expired", "", "活动提醒已暂停",
                wrongAccount
                    ? "续期后的账号不一致，点此打开 App 重新登录后恢复"
                    : "登录状态已失效，点此打开 App 重新登录后恢复");
        } catch (Exception e) {
            Log.w(TAG, "auth notify failed", e);
        }
    }

    /** 「发送测试通知」按钮：空串表示发送成功，否则返回原因 */
    static String testNotify(Context ctx) {
        try {
            ensureChannel(ctx);
            String blocked = notifyBlocker(ctx);
            if (!blocked.isEmpty()) return blocked;
            NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return "系统通知服务不可用";
            boolean ok = post(nm, ctx, "test-push", "", "新活动推送测试",
                "如果你能看到这条通知，说明新活动推送可以正常送达。");
            return ok ? "" : "通知发送失败";
        } catch (Exception e) {
            return "通知发送失败：" + (e.getMessage() == null ? "未知原因" : e.getMessage());
        }
    }

    /** 「检查登录状态」：单页只读探测，不改快照、不发通知 */
    static JSONObject probeSession(Context ctx) {
        JSONObject out = new JSONObject();
        long now = System.currentTimeMillis();
        String status;
        String msg;
        JSONObject cfg = NewActPlugin.loadConfig(ctx);
        String uid = cfg == null ? "" : s(cfg, "uid");
        String cookie = cfg == null ? "" : s(cfg, "cookie");
        if (cfg == null || !cfg.optBoolean("on", false) || uid.isEmpty() || cookie.isEmpty()) {
            status = "SIGNED_OUT";
            msg = "推送未开启或未登录";
        } else {
            Page p = fetch(url(uid, 0, 0), cookie);
            if (p.items != null) {
                status = "OK";
                msg = "登录状态正常";
            } else if (p.errKind == ERR_AUTH) {
                status = "NEED_LOGIN";
                msg = "服务端确认登录已失效";
            } else if (p.errKind == ERR_DENIED) {
                status = "FORBIDDEN";
                msg = "当前账号无权访问活动列表";
            } else {
                status = "RETRY_LATER";
                msg = p.err == null || p.err.isEmpty() ? "网络不可用" : p.err;
            }
        }
        try {
            out.put("status", status);
            out.put("msg", msg);
            out.put("at", now);
            SharedPreferences sp = NewActPlugin.prefs(ctx);
            JSONObject st = loadStateObject(sp);
            if (st == null) st = new JSONObject();
            st.put("lastProbeAt", now);
            st.put("lastProbeStatus", status);
            st.put("lastProbeMsg", msg);
            sp.edit().putString(NewActPlugin.STATE, st.toString()).apply();
        } catch (Exception ignored) {
            // 探测结果写不进不影响返回
        }
        return out;
    }

    private static JSONObject loadStateObject(SharedPreferences sp) {
        try {
            String raw = sp.getString(NewActPlugin.STATE, null);
            return raw == null ? null : new JSONObject(raw);
        } catch (Exception e) {
            return null;
        }
    }

    private static String summary(int hitCount, int pushCount, boolean base) {
        if (base) return "已记下 " + hitCount + " 个活动";
        if (pushCount > 0) return "新增 " + pushCount + " 个（范围内 " + hitCount + " 个）";
        return "范围内 " + hitCount + " 个 · 无新增";
    }

    /* ---------------- 候选集 ---------------- */

    /** 一条候选活动：字段可能来自 type=3 或 type=0，缺失的用另一个补 */
    private static final class Cand {
        static final String KIND_NEW = "new";
        static final String KIND_SOON = "soon";
        static final String KIND_GO = "go";

        String acid = "";
        String name = "";
        String level = "";
        String zzmc = "";
        String xq = "";
        String mxdx = "";
        String hdlx = "";
        String ekey = "";
        String xs = "";
        /** 活动开始时间（通知里显示） */
        String start = "";
        /** 报名开始时间 */
        String enrolStart = "";
        long pubMs;
        /** u=即将可报名 / e=可报名 */
        String state = "e";
        String kind = KIND_NEW;
    }

    /**
     * 合成候选集。
     * - type=3 是"可报名"的全量，作为骨架
     * - type=0 是最新 50 条（倒序），① 补字段 ② 提供"报名未开始"的活动
     * 同一条活动两路都有时，字段优先取 type=0（它有 xq/mxdx/hdxs）。
     */
    private static Map<String, Cand> buildCandidates(List<JSONObject> reg,
                                                     List<JSONObject> newest,
                                                     long now) {
        Map<String, JSONObject> full = new LinkedHashMap<>();
        if (newest != null) {
            for (JSONObject a : newest) {
                String acid = s(a, "acid");
                if (!acid.isEmpty()) full.put(acid, a);
            }
        }

        Map<String, Cand> out = new LinkedHashMap<>();

        if (reg != null) {
            for (JSONObject a : reg) {
                String acid = s(a, "acid");
                if (acid.isEmpty()) continue;
                Cand c = make(acid, a, full.get(acid), now);
                // 报名已经结束的从"可报名"里剔掉（列表偶尔不下架）
                if (c == null || "".equals(c.state)) continue;
                out.put(acid, c);
            }
        }

        if (newest != null) {
            for (JSONObject a : newest) {
                String acid = s(a, "acid");
                if (acid.isEmpty()) continue;
                Cand c = make(acid, a, a, now);
                if (c == null) continue;
                // 这里只补充"还没到报名时间"的；已经在报名期的上面已经拿到了
                if (!"u".equals(c.state)) continue;
                Cand exist = out.get(acid);
                if (exist == null) out.put(acid, c);
            }
        }
        return out;
    }

    private static Cand make(String acid, JSONObject base, JSONObject full, long now) {
        JSONObject g = full != null ? full : base;
        Cand c = new Cand();
        c.acid = acid;
        c.name = first(g, base, "name");
        c.level = first(g, base, "hdjbmc");
        c.zzmc = first(g, base, "zzmc");
        c.xq = first(g, base, "xq");
        c.mxdx = first(g, base, "mxdx");
        c.hdlx = first(g, base, "hdlx");
        c.ekey = first(g, base, "ekey");
        c.xs = num(g, "hdxs");
        if (c.xs.isEmpty() && g != base) c.xs = num(base, "hdxs");
        c.start = first(g, base, "startdatetime");
        c.enrolStart = first(g, base, "enrolstartdatetime");
        String enrolEnd = first(g, base, "enrolenddatetime");
        c.pubMs = parseMs(first(g, base, "pubdatetime"));

        c.state = phaseOf(c.enrolStart, enrolEnd, now);
        c.kind = "u".equals(c.state) ? Cand.KIND_SOON : Cand.KIND_NEW;
        if (c.acid.isEmpty()) return null;
        return c;
    }

    /** 空串表示"已结束或无效"，u=未开始报名，e=可报名 */
    private static String phaseOf(String es, String ee, long now) {
        long e = parseMs(ee);
        if (e > 0 && e < now) return "";
        long s = parseMs(es);
        if (s > 0 && s > now) return "u";
        return "e";
    }

    private static String first(JSONObject a, JSONObject b, String key) {
        String v = s(a, key);
        if (!v.isEmpty()) return v;
        return s(b, key);
    }

    /* ---------------- 筛选（与前端 filterActivities 同口径） ---------------- */

    private static boolean matched(Cand c, JSONObject cfg) {
        if (!cfg.optBoolean("filterOn", true)) return true;

        // v2：普通（所在班级）/ 高级（校级排除、院级、班级三组）+ 全局校区；与 src/api/filter.ts 同一口径
        String level = c.level == null ? "" : c.level.trim();
        String group = "校级".equals(level) ? "school"
            : "院级".equals(level) ? "college"
            : "班级".equals(level) ? "cls" : "";
        // 不是校级/院级/班级的活动：不参与筛选，始终显示
        if (group.isEmpty()) return true;

        JSONObject filters = null;
        try {
            String raw = cfg.optString("filters", "");
            if (!raw.isEmpty() && !"null".equals(raw)) filters = new JSONObject(raw);
        } catch (Exception ignored) {
            // 坏配置按不筛选处理
        }
        if (filters == null) return true;

        boolean advanced = "advanced".equals(filters.optString("mode", "simple"));
        // 范围外仍显示哪些面向对象：openMxdx（默认 全体学生 + 空值；全体学生固定包含）
        List<String> openList = listOf(filters, "openMxdx");
        if (openList.isEmpty()) {
            openList.add("全体学生");
            openList.add("空值");
        }
        if (!openList.contains("全体学生")) openList.add("全体学生");
        // 面向对象归一：空值记为「空值」；命中 openList 才算公开，内部成员等始终隐藏
        String mxRaw = c.mxdx == null ? "" : c.mxdx.trim();
        String mxKey = mxRaw.isEmpty() ? "空值" : mxRaw;
        boolean open = "全体学生".equals(mxKey) || openList.contains(mxKey);
        String org = c.zzmc == null ? "" : c.zzmc.trim();

        // 1) 举办单位范围（空 = 该级别不筛选）
        List<String> units = new ArrayList<>();
        if (advanced) {
            JSONObject g = filters.optJSONObject(group);
            if (g != null) units = listOf(g, "units");
        } else if ("cls".equals(group)) {
            JSONObject sp = filters.optJSONObject("simple");
            if (sp != null) units = listOf(sp, "cls");
        }
        if (!units.isEmpty()) {
            boolean inScope;
            if ("校级".equals(level)) {
                // 排除制：勾选的单位 = 范围外；未勾选 = 范围内
                inScope = true;
                for (String u : units) {
                    if (orgMatches(org, u)) {
                        inScope = false;
                        break;
                    }
                }
            } else if ("院级".equals(level)) {
                inScope = false;
                for (String col : units) {
                    if (collegeMatches(org, col)) {
                        inScope = true;
                        break;
                    }
                }
            } else {
                inScope = false;
                for (String u : units) {
                    if (orgMatches(org, u)) {
                        inScope = true;
                        break;
                    }
                }
            }
            // 范围外：命中 openMxdx 的照常显示；内部成员 / 未选中的自定义隐藏
            if (!inScope && !open) return false;
        }

        // 2) 校区：仅高级模式生效；空 / "全部" 一律显示；新校区归到国际工程师学院
        if (advanced) {
            List<String> xq = listOf(filters, "xq");
            if (!xq.isEmpty()) {
                String x = normalizeXq(c.xq);
                if (!x.isEmpty() && !"全部".equals(x) && !xq.contains(x)) return false;
            }
        }
        return true;
    }

    /* -------- 新筛选用的小工具（与前端 filter.ts 对应） -------- */

    private static String stripSpace(String s) {
        if (s == null) return "";
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < s.length(); i++) {
            char ch = s.charAt(i);
            if (!Character.isWhitespace(ch)) sb.append(ch);
        }
        return sb.toString().trim();
    }

    /** 校区统一：抓包里的「新校区」归到选项「国际工程师学院」 */
    private static String normalizeXq(String v) {
        String s = v == null ? "" : v.trim();
        if ("新校区".equals(s)) return "国际工程师学院";
        return s;
    }

    private static boolean orgMatches(String org, String unit) {
        String o = stripSpace(org);
        String u = stripSpace(unit);
        if (o.isEmpty() || u.isEmpty()) return false;
        return o.equals(u) || o.contains(u) || u.contains(o);
    }

    private static boolean collegeMatches(String org, String college) {
        String o = org == null ? "" : org.trim();
        String col = stripSpace(college);
        if (col.endsWith("学院")) col = col.substring(0, col.length() - 2);
        if (o.isEmpty() || col.isEmpty()) return false;
        Matcher m = COLLEGE.matcher(o);
        if (m.find()) {
            String oc = m.group();
            String core = oc.endsWith("学院") ? oc.substring(0, oc.length() - 2) : oc;
            if (core.contains(col)) return true;
        }
        return o.contains(col);
    }

    /* ---------------- 通知 ---------------- */

    /**
     * 确保通知渠道存在（以 IMPORTANCE_HIGH 创建）。
     * 顺带删掉旧渠道：Android 的渠道一旦创建，代码再改 importance 就不再生效，
     * 上一版被用户在系统里调成"无声/不横幅"的话永远救不回来，只能换 id 重来。
     */
    static void ensureChannel(Context ctx) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        try {
            NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;

            NotificationChannel dead = nm.getNotificationChannel(CHANNEL_OLD);
            if (dead != null) nm.deleteNotificationChannel(CHANNEL_OLD);

            NotificationChannel ch = new NotificationChannel(
                CHANNEL, "新活动", NotificationManager.IMPORTANCE_HIGH
            );
            ch.setDescription("筛选范围内出现了新的可报名 / 即将报名活动");
            // 横幅（heads-up）还取决于系统里的「悬浮通知」开关，这里把能设的都设满
            ch.enableVibration(true);
            ch.setVibrationPattern(new long[]{0, 300, 160, 300});
            ch.setShowBadge(true);
            ch.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
            nm.createNotificationChannel(ch);
        } catch (Exception e) {
            Log.w(TAG, "channel failed", e);
        }
    }

    /** 发送通知；返回没能发出去（需要下轮重试）的活动 acid 集合 */
    private static Set<String> notifyAll(Context ctx, String uid, String cookie, List<Cand> push) {
        Set<String> failed = new HashSet<>();
        NotificationManager nm;
        try {
            nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) {
                for (Cand c : push) failed.add(c.acid);
                return failed;
            }
            ensureChannel(ctx);
            if (!notifyBlocker(ctx).isEmpty()) {
                for (Cand c : push) failed.add(c.acid);
                return failed;
            }

            int n = Math.min(push.size(), MAX_NOTICES);
            for (int i = 0; i < n; i++) {
                Cand c = push.get(i);
                try {
                    // 学时只有详情里一定有，只给要推的这几条补，避免无谓请求
                    if (c.xs.isEmpty()) c.xs = detailXs(uid, cookie, c.acid);

                    String title;
                    if (Cand.KIND_GO.equals(c.kind)) title = join("开始报名", c.level);
                    else if ("u".equals(c.state)) title = join("即将可报名", c.level);
                    else title = join("新活动", c.level);

                    // 即将报名的，用户最关心"什么时候开抢"，就把报名时间放前面
                    String when = "u".equals(c.state) && !c.enrolStart.isEmpty()
                        ? "报名 " + fmtTime(c.enrolStart)
                        : fmtTime(c.start);

                    StringBuilder text = new StringBuilder(c.name);
                    if (!when.isEmpty() || !c.xs.isEmpty()) {
                        text.append('\n').append(when);
                        if (!when.isEmpty() && !c.xs.isEmpty()) text.append(" · ");
                        if (!c.xs.isEmpty()) text.append(c.xs).append(" 学时");
                    }
                    if (!post(nm, ctx, c.acid + "·" + c.kind, c.acid, title, text.toString())) {
                        failed.add(c.acid);
                    }
                } catch (Exception e) {
                    Log.w(TAG, "notify one failed", e);
                    failed.add(c.acid);
                }
            }

            if (push.size() > n) {
                boolean ok = post(nm, ctx, "more", "", "还有 " + (push.size() - n) + " 个新活动",
                    "打开 App 就能看到完整的可报名列表");
                if (!ok) {
                    for (int i = n; i < push.size(); i++) failed.add(push.get(i).acid);
                }
            }
        } catch (Exception e) {
            Log.w(TAG, "notify failed", e);
            for (Cand c : push) failed.add(c.acid);
        }
        return failed;
    }

    private static String join(String a, String b) {
        return b == null || b.isEmpty() ? a : a + " · " + b;
    }

    private static boolean post(NotificationManager nm, Context ctx, String tag, String acid,
                                String title, String text) {
        try {
            Intent open = new Intent(ctx, MainActivity.class);
            open.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            if (acid != null && !acid.isEmpty()) open.putExtra("acid", acid);
            int piFlags = PendingIntent.FLAG_UPDATE_CURRENT;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) piFlags |= PendingIntent.FLAG_IMMUTABLE;
            PendingIntent pi = PendingIntent.getActivity(ctx, tag.hashCode(), open, piFlags);

            NotificationCompat.Builder b = new NotificationCompat.Builder(ctx, CHANNEL)
                .setSmallIcon(R.drawable.ic_stat_erke)
                .setContentTitle(title)
                .setContentText(text)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(text))
                .setAutoCancel(true)
                // 以下几条都是为了让它在顶部横幅弹出，而不是只静静躺在通知栏：
                // CATEGORY_MESSAGE 会被系统当作"消息类"，多数 ROM 更愿意弹横幅；
                // 声音/震动交给渠道，但旧系统（Android 8 以下）只认 defaults
                .setCategory(NotificationCompat.CATEGORY_MESSAGE)
                .setDefaults(NotificationCompat.DEFAULT_ALL)
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .setPriority(NotificationCompat.PRIORITY_MAX)
                .setWhen(System.currentTimeMillis())
                .setShowWhen(true)
                .setContentIntent(pi);

            nm.notify(tag.hashCode(), b.build());
            return true;
        } catch (Exception e) {
            Log.w(TAG, "post failed", e);
            return false;
        }
    }

    /* ---------------- 存储 ---------------- */

    /** 快照指纹：筛选条件变了就重建基线，避免"放开条件"瞬间冒出几十条"新"活动 */
    private static String fingerprint(String uid, JSONObject cfg) {
        return uid + "|" + (cfg.optBoolean("filterOn", true) ? 1 : 0)
            + "|" + cfg.optString("filters", "");
    }

    private static String joinList(List<String> list) {
        StringBuilder sb = new StringBuilder();
        for (String s : list) {
            if (sb.length() > 0) sb.append(',');
            sb.append(s);
        }
        return sb.toString();
    }

    private static JSONObject readSnap(SharedPreferences sp, String key) {
        try {
            String raw = sp.getString(key, null);
            if (raw == null || raw.trim().isEmpty()) return null;
            // 旧版本存的是纯 acid 数组，结构不同，当作没有基线重建
            if (raw.trim().startsWith("[")) return null;
            return new JSONObject(raw);
        } catch (Exception e) {
            return null;
        }
    }

    private static void saveSnap(SharedPreferences sp, String seenKey, String fkKey,
                                 String fk, List<Cand> hits, JSONObject old, Set<String> keepOldFor) {
        try {
            JSONObject out = new JSONObject();
            int i = 0;
            // 先把通知失败/未发出的旧条目保住，避免被数量上限截掉
            if (old != null && keepOldFor != null) {
                for (String acid : keepOldFor) {
                    if (i >= SNAP_LIMIT) break;
                    JSONObject prev = old.optJSONObject(acid);
                    if (prev != null) {
                        out.put(acid, prev);
                        i++;
                    }
                }
            }
            for (Cand c : hits) {
                if (i >= SNAP_LIMIT) break;
                if (keepOldFor != null && keepOldFor.contains(c.acid)) continue;
                JSONObject o = new JSONObject();
                o.put("n", c.name);
                o.put("lv", c.level);
                o.put("t", c.start);
                o.put("es", c.enrolStart);
                o.put("xs", c.xs);
                o.put("st", c.state);
                out.put(c.acid, o);
                i++;
            }
            sp.edit().putString(seenKey, out.toString()).putString(fkKey, fk).apply();
        } catch (Exception ignored) {
            // 写不进去下次会重复推，不影响功能
        }
    }

    /** 检查结果单独存（含状态、连续失败、续期结果与最近 30 条记录），不保存任何凭据 */
    private static void saveState(Context ctx, String status, int found, int total, String msg,
                                  boolean needLogin, boolean renewTried, String uid) {
        try {
            SharedPreferences sp = NewActPlugin.prefs(ctx);
            JSONObject st = loadStateObject(sp);
            if (st == null) st = new JSONObject();
            long now = System.currentTimeMillis();
            boolean ok = "OK".equals(status) || "RENEWED".equals(status);
            int prevFail = st.optInt("failCount", 0);
            int failCount = ok ? 0 : prevFail + 1;
            long lastSuccessAt = ok ? now : st.optLong("lastSuccessAt", 0);
            long lastRenewAt = st.optLong("lastRenewAt", 0);
            String lastRenewMsg = st.optString("lastRenewMsg", "");
            if (renewTried) {
                lastRenewAt = now;
                lastRenewMsg = "未接入官方后台续期，需要本人重新登录";
            }
            st.put("lastAt", now);
            st.put("lastStatus", status == null ? "" : status);
            st.put("lastFound", Math.max(0, found));
            st.put("lastTotal", Math.max(0, total));
            st.put("lastMsg", msg == null ? "" : msg);
            st.put("needLogin", needLogin);
            st.put("pausedUid", needLogin ? (uid == null ? "" : uid) : "");
            st.put("pausedStatus", needLogin ? (status == null ? "" : status) : "");
            st.put("failCount", failCount);
            st.put("lastSuccessAt", lastSuccessAt);
            st.put("lastRenewAt", lastRenewAt);
            st.put("lastRenewMsg", lastRenewMsg);
            JSONArray hist = st.optJSONArray("history");
            JSONArray out = new JSONArray();
            JSONObject item = new JSONObject();
            item.put("at", now);
            item.put("status", status == null ? "" : status);
            item.put("found", Math.max(0, found));
            item.put("total", Math.max(0, total));
            item.put("msg", msg == null ? "" : msg);
            out.put(item);
            if (hist != null) {
                for (int i = 0; i < hist.length() && out.length() < HISTORY_LIMIT; i++) out.put(hist.opt(i));
            }
            st.put("history", out);
            sp.edit().putString(NewActPlugin.STATE, st.toString()).apply();
        } catch (Exception ignored) {
            // 只是诊断信息
        }
    }

    /* ---------------- 拉列表 / 解析 ---------------- */

    private static String url(String uid, int type, int page) {
        return HOST + "/wxController/ActivityForStu?edt=&hdxs=" + PAGE_SIZE
            + "&type=" + type + "&pageIndex=" + page + "&userId=" + enc(uid);
    }

    /** 一页数据；items==null 表示这次不可用（errKind 区分登录失效/无权限/网络/接口） */
    private static final class Page {
        List<JSONObject> items;
        int errKind = ERR_NONE;
        String err = "";
    }

    /** 一路列表的翻页结果；items==null 表示第一页就失败，complete=false 表示中途失败/超时 */
    private static final class Fetched {
        List<JSONObject> items;
        int errKind = ERR_NONE;
        String err = "";
        boolean complete;
    }

    /**
     * 往后翻页直到返回不足一页/空页。服务端每页约 50 条，单页 8 秒连接、12 秒读取；
     * 用总预算 deadline 限制广播接收器里的总耗时，拿不全时整路作废（保留上次完整结果）。
     */
    private static Fetched fetchPages(String uid, String cookie, int type, int maxPages, long deadline) {
        Fetched out = new Fetched();
        List<JSONObject> all = new ArrayList<>();
        for (int page = 0; page < maxPages; page++) {
            if (System.currentTimeMillis() > deadline) {
                out.err = "检查超时";
                out.errKind = ERR_TIMEOUT;
                out.items = page == 0 ? null : all;
                out.complete = false;
                return out;
            }
            Page p = fetch(url(uid, type, page), cookie);
            if (p.items == null) {
                out.errKind = p.errKind;
                out.err = p.err;
                out.items = page == 0 ? null : all;
                out.complete = false;
                return out;
            }
            all.addAll(p.items);
            if (p.items.isEmpty() || p.items.size() < PAGE_SIZE) {
                out.items = all;
                out.errKind = ERR_NONE;
                out.err = "";
                out.complete = true;
                return out;
            }
        }
        out.items = all;
        out.complete = true;
        return out;
    }

    private static Page fetch(String url, String cookie) {
        Page p = new Page();
        Raw raw = httpGet(url, cookie);
        if (raw.body == null) {
            p.errKind = raw.errKind;
            p.err = raw.err;
            return p;
        }
        String t = raw.body.trim();
        if (t.isEmpty()) {
            p.errKind = ERR_NETWORK;
            p.err = "响应为空";
            return p;
        }
        if (t.startsWith("<")) {
            // 返回 HTML＝被重定向到登录页（明确的会话失效信号）
            p.errKind = ERR_AUTH;
            p.err = "登录已失效";
            return p;
        }
        try {
            JSONObject json = new JSONObject(t);
            int code = json.optInt("code", -1);
            if (code != 200) {
                String m = s(json, "msg");
                // 会话失效在二课接口里常见形态：HTTP 200 + {"code":500,"msg":"操作受限，请联系管理员"}
                if (code == 401 || isSessionMsg(m)) {
                    p.errKind = ERR_AUTH;
                    p.err = "登录已失效";
                } else if (code == 403 || isDeniedMsg(m)) {
                    p.errKind = ERR_DENIED;
                    p.err = "当前账号无权访问活动列表";
                } else {
                    p.errKind = ERR_API;
                    p.err = m.isEmpty() ? "接口返回异常" : "接口返回异常：" + m;
                }
                return p;
            }
            List<JSONObject> out = new ArrayList<>();
            JSONArray data = json.optJSONArray("data");
            if (data != null) {
                for (int i = 0; i < data.length(); i++) {
                    JSONObject a = data.optJSONObject(i);
                    if (a != null && !s(a, "acid").isEmpty()) out.add(a);
                }
            }
            p.items = out;
            return p;
        } catch (Exception e) {
            Log.w(TAG, "parse failed", e);
            p.errKind = ERR_API;
            p.err = "接口返回异常";
            return p;
        }
    }

    private static final class Raw {
        String body;
        int errKind = ERR_NONE;
        String err = "";
    }

    private static Raw httpGet(String url, String cookie) {
        Raw out = new Raw();
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL(url).openConnection();
            c.setRequestMethod("GET");
            c.setConnectTimeout(8000);
            c.setReadTimeout(12000);
            c.setRequestProperty("User-Agent", UA);
            c.setRequestProperty("Accept", "*/*");
            c.setRequestProperty("Referer", HOST + "/yb/");
            c.setRequestProperty("Origin", HOST);
            if (cookie != null && !cookie.isEmpty()) c.setRequestProperty("Cookie", cookie);

            int code = c.getResponseCode();
            if (code == 401 || code == 403) {
                out.errKind = code == 403 ? ERR_DENIED : ERR_AUTH;
                out.err = code == 403 ? "当前账号无权访问活动列表" : "登录已失效";
                return out;
            }
            InputStream in = code >= 400 ? c.getErrorStream() : c.getInputStream();
            if (in == null) {
                out.errKind = ERR_NETWORK;
                out.err = "网络不可用";
                return out;
            }
            StringBuilder sb = new StringBuilder();
            try (BufferedReader br = new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8))) {
                String line;
                while ((line = br.readLine()) != null) sb.append(line);
            }
            out.body = sb.toString();
            return out;
        } catch (SocketTimeoutException e) {
            Log.w(TAG, "get timeout", e);
            out.errKind = ERR_TIMEOUT;
            out.err = "请求超时";
            return out;
        } catch (Exception e) {
            Log.w(TAG, "get failed", e);
            out.errKind = ERR_NETWORK;
            out.err = "网络不可用";
            return out;
        } finally {
            if (c != null) c.disconnect();
        }
    }

    private static String get(String url, String cookie) {
        return httpGet(url, cookie).body;
    }

    /** 学时只在详情里有（列表的 type=3 缺这个字段），推之前给这几条补一下 */
    private static String detailXs(String uid, String cookie, String acid) {
        try {
            String body = get(HOST + "/wxController/getActivity?acid=" + enc(acid)
                + "&openId=" + enc(uid), cookie);
            if (body == null) return "";
            String t = body.trim();
            if (t.isEmpty() || t.startsWith("<")) return "";
            JSONObject j = new JSONObject(t);
            if (j.optInt("code", -1) != 200) return "";
            JSONObject data = j.optJSONObject("data");
            if (data == null) return "";
            JSONObject ac = data.optJSONObject("ac");
            if (ac == null) ac = data;
            String v = num(ac, "HDXS");
            if (v.isEmpty()) v = num(ac, "hdxs");
            return v;
        } catch (Exception e) {
            return "";
        }
    }

    /* ---------------- 小工具 ---------------- */

    /** 接口文案像不像"会话失效"；与前端 client.ts 的 SESSION_MSG 同口径（宁宽勿窄） */
    private static boolean isSessionMsg(String m) {
        if (m == null || m.isEmpty()) return false;
        String[] keys = {
            "操作受限", "联系管理员", "重新登录", "重新登陆", "账号异常", "登录已过期",
            "未登录", "请登录", "登录超时", "会话失效", "会话过期", "会话超时", "登录已失效"
        };
        for (String k : keys) {
            if (m.contains(k)) return true;
        }
        return false;
    }

    /** 明确的无权限文案（不是登录失效） */
    private static boolean isDeniedMsg(String m) {
        if (m == null || m.isEmpty()) return false;
        String[] keys = {"无权限", "没有权限", "无权访问", "禁止访问", "forbidden", "Forbidden"};
        for (String k : keys) {
            if (m.contains(k)) return true;
        }
        return false;
    }

    /**
     * 安全取字符串：JSON null / 字面量"null" / 缺字段 一律当空串。
     * org.json 的 optString 会把 JSON null 转成 "null"，正是旧版筛选全灭的原因。
     */
    private static String s(JSONObject o, String key) {
        if (o == null || key == null) return "";
        try {
            Object v = o.opt(key);
            if (v == null || v == JSONObject.NULL) return "";
            String str = String.valueOf(v).trim();
            if ("null".equalsIgnoreCase(str)) return "";
            return str;
        } catch (Exception e) {
            return "";
        }
    }

    /** hdxs 可能是 2 / 2.0 / "2"，统一成 "2"；取不到返回空串 */
    private static String num(JSONObject o, String key) {
        if (o == null) return "";
        try {
            Object v = o.opt(key);
            if (v == null || v == JSONObject.NULL) return "";
            double d = Double.parseDouble(String.valueOf(v).trim());
            if (d <= 0) return "";
            if (d == Math.floor(d)) return String.valueOf((long) d);
            return String.valueOf(d);
        } catch (Exception e) {
            return "";
        }
    }

    private static long parseMs(String v) {
        if (v == null) return 0;
        String t = v.trim();
        if (t.length() < 19) return 0;
        try {
            SimpleDateFormat f = new SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.CHINA);
            return f.parse(t.substring(0, 19)).getTime();
        } catch (Exception e) {
            return 0;
        }
    }

    /** "2026-06-05 14:00:00" → "6月5日 14:00" */
    private static String fmtTime(String s) {
        if (s == null || s.length() < 16) return "";
        try {
            int mo = Integer.parseInt(s.substring(5, 7));
            int d = Integer.parseInt(s.substring(8, 10));
            String hm = s.substring(11, 16);
            return mo + "月" + d + "日 " + hm;
        } catch (Exception e) {
            return s;
        }
    }

    private static String enc(String v) {
        try {
            return URLEncoder.encode(v == null ? "" : v, "UTF-8");
        } catch (Exception e) {
            return "";
        }
    }

    private static List<String> listOf(JSONObject cfg, String key) {
        List<String> out = new ArrayList<>();
        JSONArray arr = cfg.optJSONArray(key);
        if (arr == null) return out;
        for (int i = 0; i < arr.length(); i++) {
            String v = arr.optString(i, "");
            if (v != null && !v.trim().isEmpty() && !"null".equalsIgnoreCase(v.trim())) {
                out.add(v.trim());
            }
        }
        return out;
    }
}
