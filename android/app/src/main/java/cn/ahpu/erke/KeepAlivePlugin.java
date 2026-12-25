package cn.ahpu.erke;

import android.app.AlarmManager;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import android.provider.Settings;

import androidx.core.app.NotificationManagerCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONObject;

/**
 * 保活设置。
 *
 * 自动报名要「App 没打开也能准时触发」，光靠 AlarmManager 不够：
 * 国产 ROM 还会看应用有没有后台运行权限、有没有被电池优化限制、有没有被自启动管理拦住。
 * 这些开关都在系统/厂商设置里，App 无法自己打开，只能引导用户点两下。
 *
 * 这里只做两件事：查状态、跳设置页。不去尝试任何绕过系统的玩法——
 * 那种做法要么失效得快，要么让用户更难理解自己到底授权了什么。
 */
@CapacitorPlugin(name = "KeepAlive")
public class KeepAlivePlugin extends Plugin {

    /** 各厂商自启动管理页，按命中顺序尝试；都不在就退回应用详情页 */
    private static final String[][] AUTO_START_PAGES = {
        {"com.miui.securitycenter", "com.miui.permcenter.autostart.AutoStartManagementActivity"},
        {"com.huawei.systemmanager", "com.huawei.systemmanager.startupmgr.ui.StartupNormalAppListActivity"},
        {"com.huawei.systemmanager", "com.huawei.systemmanager.optimize.process.ProtectActivity"},
        {"com.hihonor.systemmanager", "com.hihonor.systemmanager.startupmgr.ui.StartupNormalAppListActivity"},
        {"com.coloros.safecenter", "com.coloros.safecenter.permission.startup.StartupAppListActivity"},
        {"com.coloros.safecenter", "com.coloros.safecenter.startupapp.StartupAppListActivity"},
        {"com.oppo.safe", "com.oppo.safe.permission.startup.StartupAppListActivity"},
        {"com.vivo.permissionmanager", "com.vivo.permissionmanager.activity.BgStartUpManagerActivity"},
        {"com.iqoo.secure", "com.iqoo.secure.ui.phoneoptimize.AddWhiteListActivity"},
        {"com.meizu.safe", "com.meizu.safe.permission.SmartBGActivity"},
        {"com.samsung.android.lool", "com.samsung.android.sm.ui.battery.BatteryActivity"},
        {"com.letv.android.letvsafe", "com.letv.android.letvsafe.AutobootManageActivity"}
    };

    @PluginMethod
    public void status(PluginCall call) {
        Context ctx = getContext();
        JSObject ret = new JSObject();
        // 悬浮窗：部分 ROM 把它当作"允许后台弹窗/后台运行"的前置条件
        ret.put("overlay", canOverlay(ctx));
        // 电池优化白名单：不加的话待机时会被 Doze 掐掉闹钟
        ret.put("battery", ignoresBattery(ctx));
        ret.put("notif", NotificationManagerCompat.from(ctx).areNotificationsEnabled());
        ret.put("exact", canExactAlarm());
        // guard 是"用户开过"，guardRunning 是"现在真的在跑"
        ret.put("guard", KeepAliveService.prefs(ctx).getBoolean(KeepAliveService.KEY_ON, false));
        ret.put("guardRunning", KeepAliveService.isRunning());
        ret.put("revive", KeepAliveService.prefs(ctx).getBoolean(KeepAliveService.KEY_REVIVE, true));
        ret.put("oem", (Build.MANUFACTURER == null ? "" : Build.MANUFACTURER).toLowerCase());
        call.resolve(ret);
    }

    @PluginMethod
    public void requestOverlay(PluginCall call) {
        Context ctx = getContext();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            try {
                Intent i = new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                    Uri.parse("package:" + ctx.getPackageName()));
                i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(i);
                call.resolve();
                return;
            } catch (Exception ignored) {
                // 少数 ROM 没有这个页面
            }
        }
        openDetails(ctx);
        call.resolve();
    }

    @PluginMethod
    public void requestBattery(PluginCall call) {
        Context ctx = getContext();
        try {
            Intent i = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
                Uri.parse("package:" + ctx.getPackageName()));
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(i);
            call.resolve();
            return;
        } catch (Exception ignored) {
            // 部分 ROM 只给列表页，不带包名
        }
        try {
            Intent i = new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS);
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(i);
        } catch (Exception e) {
            openDetails(ctx);
        }
        call.resolve();
    }

    /**
     * 跳厂商的自启动管理页。
     * 返回 opened=oem 表示进了厂商页面，opened=details 表示只能退到应用详情页，
     * 界面据此提示用户"在应用信息里找自启动 / 允许后台运行"。
     */
    @PluginMethod
    public void openAutoStart(PluginCall call) {
        Context ctx = getContext();
        for (String[] page : AUTO_START_PAGES) {
            try {
                Intent i = new Intent();
                i.setComponent(new android.content.ComponentName(page[0], page[1]));
                i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(i);
                JSObject ret = new JSObject();
                ret.put("opened", "oem");
                call.resolve(ret);
                return;
            } catch (Exception ignored) {
                // 换下一个候选
            }
        }
        openDetails(ctx);
        JSObject ret = new JSObject();
        ret.put("opened", "details");
        call.resolve(ret);
    }

    @PluginMethod
    public void openAppDetails(PluginCall call) {
        openDetails(getContext());
        call.resolve();
    }

    @PluginMethod
    public void startGuard(PluginCall call) {
        Context ctx = getContext();
        try {
            Intent i = new Intent(ctx, KeepAliveService.class);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                ctx.startForegroundService(i);
            } else {
                ctx.startService(i);
            }
            KeepAliveService.prefs(ctx).edit().putBoolean(KeepAliveService.KEY_ON, true).apply();
            JSObject ret = new JSObject();
            ret.put("guard", true);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject(e.getMessage() == null ? "无法启动守护服务" : e.getMessage());
        }
    }

    @PluginMethod
    public void stopGuard(PluginCall call) {
        Context ctx = getContext();
        // 先落开关再停服务：onDestroy 里会读这个标记，顺序反了会把服务又拉回来
        KeepAliveService.prefs(ctx).edit().putBoolean(KeepAliveService.KEY_ON, false).apply();
        try {
            ctx.stopService(new Intent(ctx, KeepAliveService.class));
        } catch (Exception ignored) {
            // 没在跑也无所谓
        }
        JSObject ret = new JSObject();
        ret.put("guard", false);
        call.resolve(ret);
    }

    /** 被划掉后台 / 被系统清掉之后，要不要自己回来 */
    @PluginMethod
    public void setRevive(PluginCall call) {
        Boolean on = call.getBoolean("on", true);
        boolean v = on == null || on;
        KeepAliveService.prefs(getContext()).edit()
            .putBoolean(KeepAliveService.KEY_REVIVE, v).apply();
        JSObject ret = new JSObject();
        ret.put("revive", v);
        call.resolve(ret);
    }

    /** 最近一次异常退出的记录（Java 崩溃有栈，被系统清掉只有时间） */
    @PluginMethod
    public void crashInfo(PluginCall call) {
        JSObject ret = new JSObject();
        String raw = CrashGuard.lastOf(getContext());
        if (raw == null) {
            ret.put("has", false);
            call.resolve(ret);
            return;
        }
        try {
            JSONObject o = new JSONObject(raw);
            ret.put("has", true);
            ret.put("at", o.optLong("at", 0));
            ret.put("time", o.optString("time", ""));
            ret.put("kind", o.optString("kind", "crash"));
            ret.put("msg", o.optString("msg", ""));
            ret.put("stack", o.optString("stack", ""));
            ret.put("device", o.optString("device", ""));
        } catch (Exception e) {
            ret.put("has", false);
        }
        call.resolve(ret);
    }

    @PluginMethod
    public void clearCrash(PluginCall call) {
        CrashGuard.clear(getContext());
        call.resolve();
    }

    /* ---------------- 状态判定 ---------------- */

    private boolean canOverlay(Context ctx) {
        return Build.VERSION.SDK_INT < Build.VERSION_CODES.M || Settings.canDrawOverlays(ctx);
    }

    private boolean ignoresBattery(Context ctx) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return true;
        PowerManager pm = (PowerManager) ctx.getSystemService(Context.POWER_SERVICE);
        return pm != null && pm.isIgnoringBatteryOptimizations(ctx.getPackageName());
    }

    private boolean canExactAlarm() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return true;
        AlarmManager am = (AlarmManager) getContext().getSystemService(Context.ALARM_SERVICE);
        return am != null && am.canScheduleExactAlarms();
    }

    private void openDetails(Context ctx) {
        try {
            Intent i = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                Uri.parse("package:" + ctx.getPackageName()));
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(i);
        } catch (Exception ignored) {
            // 应用详情页都打不开就只能作罢
        }
    }
}
