package cn.ahpu.erke;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONObject;

import java.util.Map;

/**
 * 开抢自动报名：把报名时刻排进系统精确闹钟。
 *
 * 为什么必须走原生：网页层的 setTimeout/setInterval 只在 App 活跃时有效，
 * 而用户往往在开抢那一刻根本没看手机。这里把时刻交给 AlarmManager，
 * 到点由 AutoEnrolReceiver 在后台直接发请求，不依赖 App 是否在前台。
 *
 * 多账号：任务以 uid+acid 为键（`job_<uid>@<acid>`）。
 * 同一个活动、两个账号同时抢时必须各存一份，否则后一个会把前一个覆盖掉；
 * PendingIntent 的 requestCode 也按这个键算，不然两个闹钟会互相顶掉。
 *
 * 每个活动最多排六个闹钟：
 *   slot 0  开抢 +0.8s   首次提交（之后在 Receiver 里按 300ms/1s 的节奏继续重试）
 *   slot 1  开抢 +21s    兼容旧任务：补发点。新任务由 Receiver 自己链式重排
 *   slot 2  开抢 -3min   会话探活，过期就提前通知用户
 *   slot 3  开抢 -60min  更早的一次探活
 *   slot 4  开抢 -30min
 *   slot 5  开抢 -10min
 *
 * 存储用 SharedPreferences 而不是传 Intent extra：
 * 闹钟触发时进程可能是冷的，额外的序列化数据不如落地存储可靠。
 */
@CapacitorPlugin(name = "AutoEnrol")
public class AutoEnrolPlugin extends Plugin {

    static final String PREFS = "erke_auto_enrol";
    static final String ACTION_RUN = "cn.ahpu.erke.AUTO_ENROL";
    static final String ACTION_WARM = "cn.ahpu.erke.AUTO_ENROL_WARM";
    static final String JOB_PREFIX = "job_";
    static final String RESULT_PREFIX = "res_";

    static final int SLOT_FIRST = 0;
    static final int SLOT_RETRY = 1;
    static final int SLOT_WARM = 2;
    /** 开抢前 1 小时的提前探测（后台只能探活，前台由用户手动刷新） */
    static final int SLOT_PREWARM = 3;
    /** -30 分钟、-10 分钟各再探一次：学校会话空闲 30 分钟就废，多探几次才能保证开抢时是活的 */
    static final int SLOT_WARM_EARLY = 4;
    static final int SLOT_WARM_MID = 5;
    /** 取消闹钟时要覆盖到的最大 slot */
    static final int SLOT_MAX = SLOT_WARM_MID;
    /** 首次提交的偏移：给服务器一点容差 */
    static final long OFFSET_FIRST = 800;
    /** 补发偏移：够用户还没来得及手动操作，也够一次网络重试 */
    static final long OFFSET_RETRY = 21_000;

    @PluginMethod
    public void schedule(PluginCall call) {
        String acid = call.getString("acid");
        long at = longOf(call, "at");
        long warmAt = longOf(call, "warmAt");
        long prewarmAt = longOf(call, "prewarmAt");
        String uid = call.getString("uid");
        String cookie = call.getString("cookie");
        String name = call.getString("name", "");
        String account = call.getString("account", "");

        if (acid == null || acid.isEmpty() || at <= 0 || uid == null || uid.isEmpty()
            || cookie == null || cookie.isEmpty()) {
            // 报出具体缺哪个：只写「缺少参数」的话，前端和用户都没法判断是报名时间算错了还是会话没存上
            StringBuilder miss = new StringBuilder();
            if (acid == null || acid.isEmpty()) miss.append("acid ");
            if (at <= 0) miss.append("at ");
            if (uid == null || uid.isEmpty()) miss.append("uid ");
            if (cookie == null || cookie.isEmpty()) miss.append("cookie ");
            call.reject("缺少参数：" + miss.toString().trim());
            return;
        }

        Context ctx = getContext();
        String key = jobKey(uid, acid);

        try {
            JSONObject job = new JSONObject();
            job.put("acid", acid);
            job.put("uid", uid);
            job.put("at", at);
            job.put("warmAt", warmAt);
            job.put("prewarmAt", prewarmAt);
            job.put("cookie", cookie);
            job.put("name", name == null ? "" : name);
            job.put("account", account == null ? "" : account);
            job.put("attempts", 0);
            job.put("bursts", 0);
            prefs(ctx).edit().putString(key, job.toString()).apply();
        } catch (Exception e) {
            call.reject("保存失败: " + e.getMessage());
            return;
        }

        scheduleAll(ctx, key, at, warmAt, prewarmAt);

        // 清理旧版本（键就是纯 acid）留下的任务：否则同一活动会被两份任务各打一遍
        try {
            cleanupLegacy(ctx, acid, key);
        } catch (Exception ignored) {
            // 清理失败不影响新任务
        }
        call.resolve();
    }

    /** 旧版本的存储键是 job_&lt;acid&gt;，requestCode 也按 acid 算 */
    private static void cleanupLegacy(Context ctx, String acid, String newKey) {
        String legacyKey = JOB_PREFIX + acid;
        if (legacyKey.equals(newKey)) return;
        SharedPreferences sp = prefs(ctx);
        if (!sp.contains(legacyKey)) return;
        sp.edit().remove(legacyKey).apply();
        AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        for (int slot = 0; slot <= SLOT_MAX; slot++) {
            Intent i = new Intent(ctx, AutoEnrolReceiver.class);
            i.setAction(slot >= SLOT_WARM ? ACTION_WARM : ACTION_RUN);
            i.putExtra("acid", acid);
            i.putExtra("slot", slot);
            int flags = PendingIntent.FLAG_UPDATE_CURRENT;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) flags |= PendingIntent.FLAG_IMMUTABLE;
            am.cancel(PendingIntent.getBroadcast(ctx, acid.hashCode() * 10 + slot, i, flags));
        }
    }

    /**
     * 取消某个账号的某个活动。
     * uid 可以不带：不带时按 acid 把所有账号的这条任务都清掉（界面上的"移除"就是这个语义）。
     */
    @PluginMethod
    public void cancel(PluginCall call) {
        String acid = call.getString("acid");
        String uid = call.getString("uid", "");
        if (acid == null || acid.isEmpty()) {
            call.reject("缺少 acid");
            return;
        }
        Context ctx = getContext();
        SharedPreferences sp = prefs(ctx);
        AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);

        // getAll 是快照，边遍历边删是安全的
        for (Map.Entry<String, ?> e : sp.getAll().entrySet()) {
            String k = e.getKey();
            String suffix;
            if (k.startsWith(JOB_PREFIX)) suffix = k.substring(JOB_PREFIX.length());
            else if (k.startsWith(RESULT_PREFIX)) suffix = k.substring(RESULT_PREFIX.length());
            else continue;
            // 新键是 uid@acid，旧键就是 acid
            String jobAcid = suffix.contains("@") ? suffix.substring(suffix.indexOf('@') + 1) : suffix;
            if (!acid.equals(jobAcid)) continue;
            if (uid != null && !uid.isEmpty() && suffix.contains("@")
                && !suffix.startsWith(uid + "@")) {
                continue;
            }
            sp.edit().remove(k).apply();
            if (am != null) {
                // requestCode 是按完整任务键算的，这里必须用同一个键去撤销
                String fullKey = JOB_PREFIX + suffix;
                for (int slot = 0; slot <= SLOT_MAX; slot++) {
                    am.cancel(pendingIntent(ctx, fullKey, slot));
                }
            }
        }
        call.resolve();
    }

    /**
     * 静默重登之后换掉该账号所有待办任务里的凭据。
     *
     * 排闹钟时把 cookie 一起存进了 prefs，服务端会话换了之后旧凭据就废了。
     * 只改这个 uid 的任务——别的账号的会话是别人自己的，绝不能被覆盖。
     */
    @PluginMethod
    public void updateCookie(PluginCall call) {
        String uid = call.getString("uid");
        String cookie = call.getString("cookie");
        if (uid == null || uid.isEmpty() || cookie == null || cookie.isEmpty()) {
            call.reject("缺少参数");
            return;
        }
        SharedPreferences sp = prefs(getContext());
        SharedPreferences.Editor ed = sp.edit();
        int n = 0;
        for (Map.Entry<String, ?> e : sp.getAll().entrySet()) {
            if (!e.getKey().startsWith(JOB_PREFIX)) continue;
            try {
                JSONObject job = new JSONObject(String.valueOf(e.getValue()));
                if (!uid.equals(job.optString("uid"))) continue;
                job.put("cookie", cookie);
                ed.putString(e.getKey(), job.toString());
                n++;
            } catch (Exception ignored) {
                // 单条坏了跳过
            }
        }
        ed.apply();
        JSObject ret = new JSObject();
        ret.put("updated", n);
        call.resolve(ret);
    }

    /** 取走后台执行结果并清空。前端启动/回前台时拉一次 */
    @PluginMethod
    public void results(PluginCall call) {
        SharedPreferences sp = prefs(getContext());
        JSArray arr = new JSArray();
        for (Map.Entry<String, ?> e : sp.getAll().entrySet()) {
            if (!e.getKey().startsWith(RESULT_PREFIX)) continue;
            try {
                arr.put(new JSONObject(String.valueOf(e.getValue())));
            } catch (Exception ignored) {
                // 脏数据直接丢弃
            }
        }
        // 结果是一次性的：读走就清，避免每次启动都重复弹"已报名"
        SharedPreferences.Editor ed = sp.edit();
        for (Map.Entry<String, ?> e : sp.getAll().entrySet()) {
            if (e.getKey().startsWith(RESULT_PREFIX)) ed.remove(e.getKey());
        }
        ed.apply();

        JSObject ret = new JSObject();
        ret.put("items", arr);
        call.resolve(ret);
    }

    /**
     * 列出当前排着的后台任务，给「保活设置 → 自动报名排程」用。
     *
     * 这里读的是任务本身（有没有存、触发时间、用的哪个账号、有没有后台结果）。
     * 闹钟到底有没有进系统队列，只有 `adb shell dumpsys alarm` 能看，
     * 但「任务在不在」已经能区分掉绝大多数"为什么没抢"。
     */
    @PluginMethod
    public void list(PluginCall call) {
        SharedPreferences sp = prefs(getContext());
        long now = System.currentTimeMillis();
        JSArray arr = new JSArray();

        for (Map.Entry<String, ?> e : sp.getAll().entrySet()) {
            String k = e.getKey();
            if (!k.startsWith(JOB_PREFIX)) continue;
            try {
                JSONObject job = new JSONObject(String.valueOf(e.getValue()));
                String acid = job.optString("acid");
                String uid = job.optString("uid");
                long at = job.optLong("at", 0);

                JSObject o = new JSObject();
                o.put("acid", acid);
                o.put("uid", uid);
                o.put("name", job.optString("name"));
                o.put("account", job.optString("account"));
                o.put("at", at);
                o.put("attempts", job.optInt("attempts", 0));
                o.put("bursts", job.optInt("bursts", 0));
                // 超过五分钟窗口还留着，说明这一轮早过了，只剩个空壳
                o.put("expired", at > 0 && at + 5 * 60 * 1000L <= now);

                // 已经写过后台结果就一起带出来，界面上能直接看到"为什么没成"
                String resRaw = sp.getString(resultKey(uid, acid), null);
                if (resRaw != null) {
                    try {
                        JSONObject r = new JSONObject(resRaw);
                        o.put("resultKind", r.optString("kind"));
                        o.put("resultMsg", r.optString("msg"));
                        o.put("resultAt", r.optLong("at", 0));
                    } catch (Exception ignored) {
                        // 脏结果忽略
                    }
                }
                arr.put(o);
            } catch (Exception ignored) {
                // 脏任务跳过
            }
        }

        boolean exact = true;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            AlarmManager am = (AlarmManager) getContext().getSystemService(Context.ALARM_SERVICE);
            exact = am != null && am.canScheduleExactAlarms();
        }

        JSObject ret = new JSObject();
        ret.put("items", arr);
        ret.put("now", now);
        ret.put("exact", exact);
        call.resolve(ret);
    }

    @PluginMethod
    public void canExact(PluginCall call) {
        boolean ok = true;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            AlarmManager am = (AlarmManager) getContext().getSystemService(Context.ALARM_SERVICE);
            ok = am != null && am.canScheduleExactAlarms();
        }
        JSObject ret = new JSObject();
        ret.put("exact", ok);
        call.resolve(ret);
    }

    /** 跳到系统的「闹钟和提醒」授权页。部分 ROM 没有这个页面，跳失败就让用户自己去设置里找 */
    @PluginMethod
    public void openExactSettings(PluginCall call) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            try {
                Intent i = new Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM);
                i.setData(Uri.parse("package:" + getContext().getPackageName()));
                i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(i);
            } catch (Exception ignored) {
                // 忽略：有些 ROM 把入口藏在应用详情里
            }
        }
        call.resolve();
    }

    /* ---------------- 内部 ---------------- */

    /**
     * 按 long 读时间字段。
     *
     * 为什么不能用 `call.getDouble()`：Capacitor 的实现只认 Double / Float / Integer
     * （见 com.getcapacitor.PluginCall#getDouble），而毫秒时间戳在 org.json 里是 Long，
     * 于是 1797127200000 会被判成"没传"，报出来是「缺少参数：at」。
     * 这个坑从自动报名上线起就在，表现是后台任务一个都排不上、前台却一切正常。
     */
    static long longOf(PluginCall call, String key) {
        try {
            Object v = call.getData().opt(key);
            if (v instanceof Number) return ((Number) v).longValue();
            if (v instanceof String) return Long.parseLong(((String) v).trim());
        } catch (Exception ignored) {
            // 解析不了当没传
        }
        return 0;
    }

    static SharedPreferences prefs(Context ctx) {
        return ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    /** 任务键：同一活动不同账号互不覆盖 */
    static String jobKey(String uid, String acid) {
        return JOB_PREFIX + uid + "@" + acid;
    }

    static String resultKey(String uid, String acid) {
        return RESULT_PREFIX + uid + "@" + acid;
    }

    /** 从任务键里拆出 acid（uid@acid 或旧的纯 acid） */
    static String acidOfKey(String key) {
        String s = key.startsWith(JOB_PREFIX) || key.startsWith(RESULT_PREFIX)
            ? key.substring(key.indexOf('_') + 1) : key;
        int at = s.indexOf('@');
        return at >= 0 ? s.substring(at + 1) : s;
    }

    static PendingIntent pendingIntent(Context ctx, String key, int slot) {
        Intent i = new Intent(ctx, AutoEnrolReceiver.class);
        boolean warmSlot = slot >= SLOT_WARM;
        i.setAction(warmSlot ? ACTION_WARM : ACTION_RUN);
        i.putExtra("key", key);
        i.putExtra("acid", acidOfKey(key));
        i.putExtra("slot", slot);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) flags |= PendingIntent.FLAG_IMMUTABLE;
        // 每个账号×活动、每个时刻独立 requestCode，否则不同闹钟会互相覆盖
        return PendingIntent.getBroadcast(ctx, key.hashCode() * 10 + slot, i, flags);
    }

    /**
     * 报名闹钟 + 四个探活点（-60、-30、-10、-3 分钟）。
     * 探活点按开抢时间推算：前端只在"离得还远"时传 warmAt，
     * 而这里每个点都必须排上——学校会话空闲 30 分钟就作废，多探几次才能保证开抢那一刻是活的。
     */
    static void scheduleAll(Context ctx, String key, long start, long warmAt, long prewarmAt) {
        long now = System.currentTimeMillis();
        alarmAt(ctx, key, SLOT_FIRST, start + OFFSET_FIRST);
        alarmAt(ctx, key, SLOT_RETRY, start + OFFSET_RETRY);

        long[] probeAts = {
            start - 60 * 60 * 1000L,
            start - 30 * 60 * 1000L,
            start - 10 * 60 * 1000L,
            warmAt > 0 ? warmAt : start - 3 * 60 * 1000L
        };
        int[] slots = {SLOT_PREWARM, SLOT_WARM_EARLY, SLOT_WARM_MID, SLOT_WARM};
        for (int i = 0; i < slots.length; i++) {
            if (probeAts[i] > now + 3000) alarmAt(ctx, key, slots[i], probeAts[i]);
        }
    }

    static void alarmAt(Context ctx, String key, int slot, long at) {
        AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        if (at <= System.currentTimeMillis() - 60_000) return; // 太旧的时刻不必再排
        PendingIntent pi = pendingIntent(ctx, key, slot);

        boolean exact = Build.VERSION.SDK_INT < Build.VERSION_CODES.S || am.canScheduleExactAlarms();
        if (exact) {
            am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi);
            return;
        }

        // 没有精确闹钟授权时，别再退回 setAndAllowWhileIdle——那条路在 Doze 下会被推迟几分钟，
        // 开抢瞬间就错过了（用户看到的现象就是"到点了没报名"）。
        // setAlarmClock 是系统眼里的"闹钟"：Doze 也照常精确触发，且不需要 SCHEDULE_EXACT_ALARM。
        // 代价是状态栏会显示一个闹钟图标（系统把它当作"下一个闹钟"），保活页里说明了这一点。
        try {
            am.setAlarmClock(new AlarmManager.AlarmClockInfo(at, pi), pi);
        } catch (Exception e) {
            // 极少数 ROM 不支持，退到原来的容忍空闲闹钟，至少不会完全不响
            am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi);
        }
    }

    /** 开机后按存储里的任务重新排一遍（六个 slot 一起） */
    static void reschedule(Context ctx, String key, long start, long warmAt, long prewarmAt) {
        scheduleAll(ctx, key, start, warmAt, prewarmAt);
    }
}
