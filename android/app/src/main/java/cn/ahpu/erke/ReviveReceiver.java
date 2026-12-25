package cn.ahpu.erke;

import android.app.AlarmManager;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;
import android.provider.Settings;
import android.util.Log;

import androidx.core.app.NotificationCompat;

/**
 * "自己回来"的执行端。三种情况共用一套逻辑：
 *
 *   ACTION_REVIVE     从最近任务里被划掉（KeepAliveService.onTaskRemoved）
 *   ACTION_RESTART    Java 层崩溃（CrashGuard）
 *   ACTION_HEARTBEAT  周期性自检：服务没了就拉起来、闹钟被 ROM 清了就补回来
 *
 * 有个绕不开的系统限制：Android 10 起禁止后台启动界面，拉起 MainActivity 会被静默拦掉。
 * 唯一稳定的豁免是"App 持有悬浮窗权限"——所以有悬浮窗就真回到界面上，
 * 没有就退化成一条通知，让用户点一下回来（这也是系统认可的做法）。
 */
public class ReviveReceiver extends BroadcastReceiver {

    private static final String TAG = "Revive";

    static final String ACTION_REVIVE = "cn.ahpu.erke.REVIVE";
    static final String ACTION_RESTART = "cn.ahpu.erke.CRASH_RESTART";
    static final String ACTION_HEARTBEAT = "cn.ahpu.erke.HEARTBEAT";

    private static final String CHANNEL = "keep_alive";
    private static final int NID = 0x2C12;

    /** 自检间隔：够密能及时补回来，又不至于明显耗电 */
    private static final long HEARTBEAT = 20 * 60 * 1000L;

    @Override
    public void onReceive(Context context, Intent intent) {
        String action = intent == null ? null : intent.getAction();
        if (action == null) return;
        Context app = context.getApplicationContext();

        try {
            if (ACTION_HEARTBEAT.equals(action)) {
                heartbeat(app);
            } else if (ACTION_RESTART.equals(action)) {
                revive(app, true);
            } else if (ACTION_REVIVE.equals(action)) {
                revive(app, false);
            }
        } catch (Throwable t) {
            // 广播里抛异常会直接 ANR/崩溃，一律吞掉
            Log.w(TAG, "revive failed", t);
        }
    }

    /* ---------------- 三条路径 ---------------- */

    /**
     * 被划掉 / 崩溃之后把自己拉回来。
     * @param fromCrash true 表示崩溃恢复，不看「划掉后自动恢复」开关——那是用户明确要的行为
     */
    private void revive(Context ctx, boolean fromCrash) {
        SharedPreferences sp = KeepAliveService.prefs(ctx);
        boolean guardOn = sp.getBoolean(KeepAliveService.KEY_ON, false);
        boolean reviveOn = sp.getBoolean(KeepAliveService.KEY_REVIVE, true);

        if (!guardOn && !fromCrash && !reviveOn) return;

        // 守护开着就先续上服务，这样即使界面拉不起来，自动报名的前台轮询还能继续
        if (guardOn) startGuard(ctx);

        boolean shown = canStartUi(ctx) && startUi(ctx, fromCrash);
        if (!shown) {
            // 后台拉不起界面，至少让用户知道 App 还在守着
            notifyBack(ctx, fromCrash);
        }
    }

    /**
     * 定期自检。不弹界面、不打扰，只负责修两件容易丢的东西：
     * 守护服务和系统闹钟——ROM 清理后台时这两样会一起没。
     */
    private void heartbeat(Context ctx) {
        SharedPreferences sp = KeepAliveService.prefs(ctx);
        if (!sp.getBoolean(KeepAliveService.KEY_ON, false)) return;

        if (!KeepAliveService.isRunning()) startGuard(ctx);
        AutoEnrolReceiver.rescheduleAll(ctx);
        scheduleHeartbeat(ctx);
    }

    /* ---------------- 工具 ---------------- */

    static void startGuard(Context ctx) {
        try {
            Intent i = new Intent(ctx, KeepAliveService.class);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                ctx.startForegroundService(i);
            } else {
                ctx.startService(i);
            }
        } catch (Throwable t) {
            // Android 12+ 后台起前台服务需要豁免（持有悬浮窗权限算）
            Log.w(TAG, "start guard failed", t);
        }
    }

    /** 排一次"回来"，delay 给系统回收进程留一点时间 */
    static void schedule(Context ctx, long delayMs) {
        alarm(ctx, ACTION_REVIVE, 0x2C13, System.currentTimeMillis() + delayMs, true);
    }

    static void scheduleHeartbeat(Context ctx) {
        alarm(ctx, ACTION_HEARTBEAT, 0x2C14, System.currentTimeMillis() + HEARTBEAT, false);
    }

    /** 开机 / 更新后重排：守护服务、心跳、报名闹钟一起恢复 */
    static void onBoot(Context ctx) {
        SharedPreferences sp = KeepAliveService.prefs(ctx);
        boolean guardOn = sp.getBoolean(KeepAliveService.KEY_ON, false);
        if (guardOn) {
            startGuard(ctx);
            scheduleHeartbeat(ctx);
        }
        AutoEnrolReceiver.rescheduleAll(ctx);
    }

    private static void alarm(Context ctx, String action, int rc, long at, boolean exact) {
        AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;

        Intent i = new Intent(ctx, ReviveReceiver.class).setAction(action);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) flags |= PendingIntent.FLAG_IMMUTABLE;
        PendingIntent pi = PendingIntent.getBroadcast(ctx, rc, i, flags);

        boolean canExact = Build.VERSION.SDK_INT < Build.VERSION_CODES.S || am.canScheduleExactAlarms();
        try {
            if (exact && canExact) {
                am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi);
            } else {
                // 心跳不必精确，容忍空闲更省电
                am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi);
            }
        } catch (SecurityException e) {
            am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi);
        }
    }

    private boolean canStartUi(Context ctx) {
        // 悬浮窗权限是 Android 10+ 后台启动 Activity 的官方豁免之一
        return Build.VERSION.SDK_INT < Build.VERSION_CODES.M || Settings.canDrawOverlays(ctx);
    }

    private boolean startUi(Context ctx, boolean fromCrash) {
        try {
            Intent i = new Intent(ctx, MainActivity.class);
            i.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK
                | Intent.FLAG_ACTIVITY_SINGLE_TOP
                | Intent.FLAG_ACTIVITY_REORDER_TO_FRONT);
            i.putExtra("revived", true);
            i.putExtra("fromCrash", fromCrash);
            ctx.startActivity(i);
            return true;
        } catch (Throwable t) {
            Log.w(TAG, "start ui failed", t);
            return false;
        }
    }

    private void notifyBack(Context ctx, boolean fromCrash) {
        try {
            NotificationManager nm =
                (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                if (nm.getNotificationChannel(CHANNEL) == null) {
                    NotificationChannel ch = new NotificationChannel(
                        CHANNEL, "开抢守护", NotificationManager.IMPORTANCE_LOW);
                    ch.setDescription("保持后台运行，收藏的活动到点自动报名");
                    ch.setShowBadge(false);
                    nm.createNotificationChannel(ch);
                }
            }

            Intent open = new Intent(ctx, MainActivity.class);
            open.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
            int piFlags = PendingIntent.FLAG_UPDATE_CURRENT;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) piFlags |= PendingIntent.FLAG_IMMUTABLE;
            PendingIntent pi = PendingIntent.getActivity(ctx, 0x2C15, open, piFlags);

            String title = fromCrash ? "已从异常中恢复" : "二课助手还在后台";
            String text = fromCrash
                ? "点一下回到刚才的页面，细节可在「保活设置」里查看"
                : "点一下返回。收藏活动的自动报名不会中断";

            nm.notify(NID, new NotificationCompat.Builder(ctx, CHANNEL)
                .setSmallIcon(android.R.drawable.stat_notify_sync)
                .setContentTitle(title)
                .setContentText(text)
                .setAutoCancel(true)
                .setPriority(NotificationCompat.PRIORITY_LOW)
                .setContentIntent(pi)
                .build());
        } catch (Throwable t) {
            Log.w(TAG, "notify failed", t);
        }
    }
}
