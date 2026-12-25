package cn.ahpu.erke;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;
import android.util.Log;

import org.json.JSONObject;

import java.io.PrintWriter;
import java.io.StringWriter;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;

/**
 * 崩溃兜底：抓未捕获异常 → 留一份记录 → 让 App 自己回来。
 *
 * 为什么要它：用户反馈"有时候莫名其妙退出了"。
 * Android 上 App 突然消失只有三种原因——Java 崩溃、native 崩溃（WebView / 渲染层）、
 * 被 ROM 省电策略或内存回收清掉。第一种能抓到栈，后两种抓不到栈，
 * 只能靠"上次启动有没有走到正常退出流程"来推断。两种都记下来，
 * 用户下次在保活页看到的是具体时间和类型，而不是又一句"莫名其妙"。
 */
public final class CrashGuard implements Thread.UncaughtExceptionHandler {

    private static final String TAG = "CrashGuard";

    static final String PREFS = "erke_crash";
    /** 最近一条异常记录（JSON），同时承载 crash 与 kill 两种类型 */
    static final String KEY_LAST = "last";
    private static final String KEY_LAST_RESTART = "last_restart";
    private static final String KEY_RESTART_COUNT = "restart_count";
    private static final String KEY_BOOT_AT = "boot_at";
    private static final String KEY_CLEAN = "clean_exit";

    /** 崩溃后延迟多久自动重开：给系统回收崩溃进程留出时间 */
    private static final long RESTART_DELAY = 1200;
    /** 防崩溃循环：这个时间窗内最多自动重开 2 次，再多就说明是必崩的 bug，反复拉起只会让用户看到闪退 */
    private static final long WINDOW = 10 * 60 * 1000L;
    private static final int MAX_RESTART = 2;

    private final Context app;
    private final Thread.UncaughtExceptionHandler prev;

    private CrashGuard(Context app, Thread.UncaughtExceptionHandler prev) {
        this.app = app;
        this.prev = prev;
    }

    public static void install(Context ctx) {
        if (ctx == null) return;
        Thread.UncaughtExceptionHandler cur = Thread.getDefaultUncaughtExceptionHandler();
        if (cur instanceof CrashGuard) return;
        Thread.setDefaultUncaughtExceptionHandler(
            new CrashGuard(ctx.getApplicationContext(), cur));
    }

    @Override
    public void uncaughtException(Thread t, Throwable e) {
        try {
            writeRecord(app, "crash", String.valueOf(e), stackOf(e));
        } catch (Throwable ignored) {
            // 记录失败也不能挡住下面交还给系统
        }
        try {
            scheduleRestart(app);
        } catch (Throwable ignored) {
            // 定时失败就只是不自动重开，不影响系统处理崩溃
        }
        // 交回系统：它负责弹"应用已停止"并回收进程。闹钟已经在系统里，进程死了照样会响。
        if (prev != null && prev != this) {
            prev.uncaughtException(t, e);
        }
    }

    /* ---------------- 记录 ---------------- */

    /**
     * 每次进程启动时调用，顺便判断上次是不是"没打招呼就没了"。
     * 上一轮如果没走到 markClean，且期间没抓到 Java 崩溃，那就是被系统清掉的 ——
     * 这正是"莫名其妙退出"最常见的那种。
     */
    static void markBoot(Context ctx) {
        try {
            SharedPreferences sp = prefs(ctx);
            long prevAt = sp.getLong(KEY_BOOT_AT, 0);
            boolean prevClean = sp.getBoolean(KEY_CLEAN, true);
            long now = System.currentTimeMillis();

            // 30 秒以内反复启动多半是崩溃重开，不重复记（崩溃本身已有更准的记录）
            if (prevAt > 0 && !prevClean && now - prevAt > 30_000L) {
                long lastRecordAt = 0;
                try {
                    String raw = sp.getString(KEY_LAST, null);
                    if (raw != null) lastRecordAt = new JSONObject(raw).optLong("at", 0);
                } catch (Throwable ignored) {
                    // 脏数据当作没有
                }
                // 上次启动之后没有新崩溃 → 说明是被系统结束的
                if (lastRecordAt < prevAt) {
                    writeRecord(ctx, "kill",
                        "进程被系统结束，没有抓到 Java 异常（通常是省电策略或内存回收）", "");
                }
            }
            sp.edit().putLong(KEY_BOOT_AT, now).putBoolean(KEY_CLEAN, false).apply();
        } catch (Throwable ignored) {
            // 记录本身不重要到值得影响启动
        }
    }

    /** 用户主动关掉界面时调用，标记这次是正常退出 */
    static void markClean(Context ctx) {
        try {
            prefs(ctx).edit().putBoolean(KEY_CLEAN, true).apply();
        } catch (Throwable ignored) {
            // 忽略
        }
    }

    static void writeRecord(Context ctx, String kind, String msg, String stack) {
        try {
            JSONObject o = new JSONObject();
            o.put("at", System.currentTimeMillis());
            o.put("time", new SimpleDateFormat("MM-dd HH:mm:ss", Locale.CHINA).format(new Date()));
            o.put("kind", kind);
            o.put("msg", msg == null ? "" : msg);
            o.put("stack", stack == null ? "" : stack);
            o.put("device", (Build.MANUFACTURER + " " + Build.MODEL).trim());
            o.put("android", Build.VERSION.RELEASE == null ? "" : Build.VERSION.RELEASE);
            prefs(ctx).edit().putString(KEY_LAST, o.toString()).apply();
        } catch (Throwable ignored) {
            // 忽略
        }
    }

    static String lastOf(Context ctx) {
        return prefs(ctx).getString(KEY_LAST, null);
    }

    static void clear(Context ctx) {
        prefs(ctx).edit().remove(KEY_LAST).apply();
    }

    static SharedPreferences prefs(Context ctx) {
        return ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    /* ---------------- 自动重开 ---------------- */

    private static void scheduleRestart(Context ctx) {
        SharedPreferences sp = prefs(ctx);
        long now = System.currentTimeMillis();
        long last = sp.getLong(KEY_LAST_RESTART, 0);
        int cnt = sp.getInt(KEY_RESTART_COUNT, 0);
        if (now - last > WINDOW) cnt = 0;

        if (cnt >= MAX_RESTART) {
            Log.w(TAG, "crash loop detected, stop auto restart");
            return;
        }
        sp.edit().putLong(KEY_LAST_RESTART, now).putInt(KEY_RESTART_COUNT, cnt + 1).apply();

        AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;

        Intent i = new Intent(ctx, ReviveReceiver.class).setAction(ReviveReceiver.ACTION_RESTART);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) flags |= PendingIntent.FLAG_IMMUTABLE;
        PendingIntent pi = PendingIntent.getBroadcast(ctx, 0x2C11, i, flags);

        long at = now + RESTART_DELAY;
        boolean exact = Build.VERSION.SDK_INT < Build.VERSION_CODES.S || am.canScheduleExactAlarms();
        try {
            if (exact) {
                am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi);
            } else {
                am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi);
            }
        } catch (SecurityException e) {
            // 没授权精确闹钟就退化成普通闹钟，晚一两秒起来也无所谓
            am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi);
        }
    }

    private static String stackOf(Throwable e) {
        if (e == null) return "";
        try {
            StringWriter sw = new StringWriter();
            PrintWriter pw = new PrintWriter(sw);
            e.printStackTrace(pw);
            pw.flush();
            String s = sw.toString();
            return s.length() > 6000 ? s.substring(0, 6000) : s;
        } catch (Throwable ignored) {
            return "";
        }
    }
}
