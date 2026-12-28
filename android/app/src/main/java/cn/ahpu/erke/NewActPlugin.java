package cn.ahpu.erke;

import android.app.AlarmManager;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;

import androidx.core.app.NotificationManagerCompat;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * 新活动推送：把"谁 + 什么筛选条件 + 多久看一次"交给原生，之后由
 * NewActReceiver 在后台定期拉列表、比对、发通知。
 *
 * 为什么不放在网页层：「有新活动时提醒我」的价值全在"App 没打开的时候"，
 * 而后台的 JS 定时器会被系统冻死。这里只做配置存储与闹钟排程，
 * 判定逻辑集中在 Receiver，保证前后台只有一份"已见活动"记录。
 */
@CapacitorPlugin(name = "NewAct")
public class NewActPlugin extends Plugin {

    static final String PREFS = "erke_new_act";
    static final String CFG = "cfg";
    /** 上一次检查的结果（时间/数量/原因），与 cfg 分开存，免得 configure 冲掉 */
    static final String STATE = "state";
    /** 下一次已排好的检查时间（毫秒时间戳）；用于避免每次同步配置都把闹钟重新计时 */
    static final String NEXT_AT = "next_at";
    static final String ACTION_CHECK = "cn.ahpu.erke.NEW_ACT_CHECK";
    /** 闹钟的 requestCode，全 App 只有一个新活动检查闹钟 */
    static final int REQ_CHECK = 2001;
    /** 系统对后台唤醒有下限，比这更频繁没有意义 */
    /**
     * 检查间隔下限。
     * 原来是 15：Doze 下 allowWhileIdle 本来就会被拖，15 分钟叠加延迟后经常半小时才到，
     * 新活动早被人抢完了。降到 5 分钟，配合精确闹钟（有授权时）能压到个位数。
     * 再低没意义：Doze 对 allowWhileIdle 的配额大约就是 9 分钟一次。
     */
    static final int MIN_MINUTES = 5;

    static SharedPreferences prefs(Context ctx) {
        return ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    /** 供 Receiver 读取 */
    static JSONObject loadConfig(Context ctx) {
        try {
            String raw = prefs(ctx).getString(CFG, null);
            if (raw == null) return null;
            return new JSONObject(raw);
        } catch (Exception e) {
            return null;
        }
    }

    @PluginMethod
    public void configure(PluginCall call) {
        String uid = str(call.getString("uid"));
        String cookie = str(call.getString("cookie"));
        boolean on = Boolean.TRUE.equals(call.getBoolean("on", false)) && !uid.isEmpty() && !cookie.isEmpty();
        int minutes = Math.max(MIN_MINUTES, intOf(call.getInt("minutes", 30), 30));

        JSONObject oldCfg = loadConfig(getContext());
        boolean wasOn = oldCfg != null && oldCfg.optBoolean("on", false);
        int oldMinutes = oldCfg != null ? oldCfg.optInt("minutes", 30) : -1;
        String oldUid = oldCfg == null ? "" : str(oldCfg.optString("uid", ""));
        String oldCookie = oldCfg == null ? "" : str(oldCfg.optString("cookie", ""));
        // 账号或 cookie 变了（切号/重新认证成功）才清除暂停状态并重新绑定会话门
        boolean authChanged = !wasOn || oldCfg == null || !oldUid.equals(uid) || !oldCookie.equals(cookie);

        try {
            JSONObject cfg = new JSONObject();
            cfg.put("uid", uid);
            cfg.put("cookie", cookie);
            cfg.put("on", on);
            cfg.put("minutes", minutes);
            cfg.put("filterOn", !Boolean.FALSE.equals(call.getBoolean("filterOn", true)));
            // 新筛选：5 维度 × 校级/院级/班级 三套配置，原样 JSON 字符串存下来
            cfg.put("filters", str(call.getString("filters")));
            // 旧字段保留空数组，避免旧版 Receiver 读到 null
            cfg.put("xq", new JSONArray());
            cfg.put("mxdx", new JSONArray());
            cfg.put("colleges", new JSONArray());
            prefs(getContext()).edit().putString(CFG, cfg.toString()).apply();
        } catch (Exception e) {
            call.reject("保存配置失败: " + e.getMessage());
            return;
        }

        final Context ctx = getContext().getApplicationContext();
        if (on) {
            // 先把渠道建出来：设置页要能立刻读到它的真实等级（横幅开没开）
            NewActReceiver.ensureChannel(ctx);
            if (authChanged) NewActReceiver.clearPaused(ctx);
            // 同一份 uid+cookie 不会重复 bind（避免每轮检查前重置暂停/并发状态）
            NewActReceiver.bindSession(ctx, uid, cookie);
            // 只有开关状态/间隔变化、之前没排过、或已排的时间已经过期时才重排；
            // 单纯同步筛选条件、刷新 cookie 不应把原定闹钟往后推
            long nextAt = prefs(ctx).getLong(NEXT_AT, 0L);
            boolean needSchedule = !wasOn || oldMinutes != minutes || nextAt <= System.currentTimeMillis();
            if (needSchedule) scheduleNext(ctx, minutes);
            // 第一次开启：立刻跑一次把当前活动记成基线，否则要等一个间隔才开始生效
            if (!prefs(ctx).contains("snap_" + uid)) {
                new Thread(() -> {
                    try {
                        NewActReceiver.runCheck(ctx.getApplicationContext());
                    } catch (Exception ignored) {
                        // 基线没建起来下次检查会再建
                    }
                }).start();
            }
        } else {
            cancel(ctx);
            NewActReceiver.logoutSession();
            NewActReceiver.clearPaused(ctx);
        }
        call.resolve();
    }

    /**
     * 立刻检查一次。前台调用时用户就在看屏幕，结果也直接回给界面。
     * 网络请求放到子线程，避免卡住 Capacitor 的桥线程。
     */
    @PluginMethod
    public void checkNow(final PluginCall call) {
        final Context ctx = getContext().getApplicationContext();
        new Thread(() -> {
            int found = 0;
            int total = 0;
            boolean ok = false;
            boolean needLogin = false;
            String status = "RETRY_LATER";
            String msg = "";
            try {
                NewActReceiver.Result r = NewActReceiver.runCheck(ctx);
                found = r.found;
                total = r.total;
                ok = r.ok;
                needLogin = r.needLogin;
                status = r.status;
                msg = r.msg;
            } catch (Exception e) {
                msg = "检查失败: " + e.getMessage();
            }
            JSObject ret = new JSObject();
            ret.put("found", found);
            ret.put("total", total);
            ret.put("ok", ok);
            ret.put("needLogin", needLogin);
            ret.put("status", status);
            ret.put("msg", msg);
            call.resolve(ret);
        }).start();
    }

    @PluginMethod
    public void stop(PluginCall call) {
        cancel(getContext());
        call.resolve();
    }

    /**
     * 当前通知渠道的状态。importance=4 才代表"会弹横幅"，
     * 用户在系统里把「新活动」调成静默的话这里读出来就是 2/3，界面上可以直说。
     */
    @PluginMethod
    public void channelState(PluginCall call) {
        JSObject ret = new JSObject();
        int importance = -1;
        boolean enabled = true;
        try {
            enabled = NotificationManagerCompat.from(getContext()).areNotificationsEnabled();
        } catch (Exception ignored) {
            // 查不出来按"开着"处理
        }
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                NotificationManager nm = (NotificationManager)
                    getContext().getSystemService(Context.NOTIFICATION_SERVICE);
                if (nm != null) {
                    NotificationChannel ch = nm.getNotificationChannel(NewActReceiver.CHANNEL);
                    if (ch != null) importance = ch.getImportance();
                }
            }
        } catch (Exception ignored) {
            // 渠道还没建出来时保持 -1
        }
        ret.put("enabled", enabled);
        ret.put("importance", importance);
        call.resolve(ret);
    }

    /** 跳到系统里的本应用通知设置，让用户自己把「悬浮通知 / 横幅」打开 */
    @PluginMethod
    public void openNotificationSettings(PluginCall call) {
        Context ctx = getContext();
        try {
            Intent i;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                i = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS);
                i.putExtra(Settings.EXTRA_APP_PACKAGE, ctx.getPackageName());
            } else {
                i = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
                i.setData(Uri.parse("package:" + ctx.getPackageName()));
            }
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(i);
            call.resolve();
        } catch (Exception e) {
            try {
                Intent i = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
                i.setData(Uri.parse("package:" + ctx.getPackageName()));
                i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(i);
                call.resolve();
            } catch (Exception e2) {
                call.reject("打不开系统设置: " + e2.getMessage());
            }
        }
    }

    @PluginMethod
    public void state(PluginCall call) {
        JSONObject cfg = loadConfig(getContext());
        JSObject ret = new JSObject();
        if (cfg == null) {
            ret.put("on", false);
            ret.put("minutes", 30);
        } else {
            ret.put("on", cfg.optBoolean("on", false));
            ret.put("minutes", cfg.optInt("minutes", 30));
        }
        ret.put("nextAt", prefs(getContext()).getLong(NEXT_AT, 0L));
        try {
            String raw = prefs(getContext()).getString(STATE, null);
            JSONObject st = raw == null ? null : new JSONObject(raw);
            if (st != null) {
                ret.put("lastAt", st.optLong("lastAt", 0));
                ret.put("lastStatus", st.optString("lastStatus", ""));
                ret.put("lastFound", st.optInt("lastFound", 0));
                ret.put("lastTotal", st.optInt("lastTotal", 0));
                ret.put("lastMsg", st.optString("lastMsg", ""));
                ret.put("needLogin", st.optBoolean("needLogin", false));
                ret.put("pausedStatus", st.optString("pausedStatus", ""));
                ret.put("failCount", st.optInt("failCount", 0));
                ret.put("lastSuccessAt", st.optLong("lastSuccessAt", 0));
                ret.put("lastRenewAt", st.optLong("lastRenewAt", 0));
                ret.put("lastRenewMsg", st.optString("lastRenewMsg", ""));
                ret.put("lastProbeAt", st.optLong("lastProbeAt", 0));
                ret.put("lastProbeStatus", st.optString("lastProbeStatus", ""));
                ret.put("lastProbeMsg", st.optString("lastProbeMsg", ""));
                JSArray hist = new JSArray();
                JSONArray arr = st.optJSONArray("history");
                if (arr != null) {
                    for (int i = 0; i < arr.length(); i++) {
                        JSONObject h = arr.optJSONObject(i);
                        if (h == null) continue;
                        JSObject o = new JSObject();
                        o.put("at", h.optLong("at", 0));
                        o.put("status", h.optString("status", ""));
                        o.put("found", h.optInt("found", 0));
                        o.put("total", h.optInt("total", 0));
                        o.put("msg", h.optString("msg", ""));
                        hist.put(o);
                    }
                }
                ret.put("history", hist);
            }
        } catch (Exception ignored) {
            // 诊断信息读不出来不影响配置
        }
        call.resolve(ret);
    }

    /** 用户重新认证成功后主动解除暂停并重建会话门（由前端「重新登录恢复」调用） */
    @PluginMethod
    public void resume(PluginCall call) {
        NewActReceiver.resetSession(getContext().getApplicationContext());
        call.resolve();
    }

    /** 登录健康中心：单页只读探测当前登录状态（不改快照、不发通知） */
    @PluginMethod
    public void probe(final PluginCall call) {
        final Context ctx = getContext().getApplicationContext();
        new Thread(() -> {
            JSONObject r = NewActReceiver.probeSession(ctx);
            JSObject ret = new JSObject();
            ret.put("status", r.optString("status", "RETRY_LATER"));
            ret.put("msg", r.optString("msg", ""));
            ret.put("at", r.optLong("at", System.currentTimeMillis()));
            call.resolve(ret);
        }).start();
    }

    /** 发送一条测试通知（设置页按钮用） */
    @PluginMethod
    public void testNotify(PluginCall call) {
        String err = NewActReceiver.testNotify(getContext().getApplicationContext());
        JSObject ret = new JSObject();
        ret.put("ok", err == null || err.isEmpty());
        ret.put("msg", err == null || err.isEmpty() ? "测试通知已发送" : err);
        call.resolve(ret);
    }

    /* ---------------- 闹钟 ---------------- */

    static PendingIntent pending(Context ctx) {
        Intent i = new Intent(ctx, NewActReceiver.class);
        i.setAction(ACTION_CHECK);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) flags |= PendingIntent.FLAG_IMMUTABLE;
        return PendingIntent.getBroadcast(ctx, REQ_CHECK, i, flags);
    }

    /**
     * 排下一次检查。
     *
     * 有精确闹钟授权就用精确的：新活动是"抢时间"的场景，
     * 差十几分钟和没推差不多。没授权才退回 allowWhileIdle——
     * 注意 Doze 对它的配额约 9 分钟一次，间隔再小也会被压到 9 分钟以上。
     */
    static void scheduleNext(Context ctx, int minutes) {
        AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        long at = System.currentTimeMillis() + Math.max(MIN_MINUTES, minutes) * 60_000L;
        PendingIntent pi = pending(ctx);
        try {
            boolean exact = Build.VERSION.SDK_INT < Build.VERSION_CODES.S || am.canScheduleExactAlarms();
            if (exact) {
                am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi);
            } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi);
            } else {
                am.set(AlarmManager.RTC_WAKEUP, at, pi);
            }
            prefs(ctx).edit().putLong(NEXT_AT, at).apply();
        } catch (Exception ignored) {
            // 排不上就等下次 App 打开时补，不影响其它功能
        }
    }

    static void cancel(Context ctx) {
        AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
        if (am != null) {
            try {
                am.cancel(pending(ctx));
            } catch (Exception ignored) {
                // 没排过也没关系
            }
        }
        prefs(ctx).edit().remove(NEXT_AT).apply();
    }

    /** 开机 / 覆盖安装后重排（闹钟会随进程一起丢） */
    static void rescheduleIfOn(Context ctx) {
        JSONObject cfg = loadConfig(ctx);
        if (cfg == null) return;
        if (cfg.optBoolean("on", false)) scheduleNext(ctx, cfg.optInt("minutes", 30));
    }

    /* ---------------- 小工具 ---------------- */

    private static String str(String s) {
        return s == null ? "" : s;
    }

    private static int intOf(Integer v, int def) {
        return v == null ? def : v;
    }

    private static JSONArray toJsonArray(JSArray arr) {
        JSONArray out = new JSONArray();
        if (arr == null) return out;
        try {
            for (int i = 0; i < arr.length(); i++) {
                Object v = arr.get(i);
                if (v != null) out.put(String.valueOf(v));
            }
        } catch (Exception ignored) {
            // 取不出来的项直接跳过，别让整个配置失败
        }
        return out;
    }
}
