package cn.ahpu.erke;

import android.content.Intent;
import android.provider.AlarmClock;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.util.Calendar;

/**
 * 把提醒写进系统时钟。
 *
 * 为什么需要它：Capacitor 的本地通知走 AlarmManager，在部分国产 ROM 上会被
 * 省电策略拦截或延迟。系统闹钟属于系统级服务，有独立的免杀白名单，几乎不会被拦。
 * 代价是需要用户在时钟界面确认一次（EXTRA_SKIP_UI 部分 ROM 支持直接设置）。
 */
@CapacitorPlugin(name = "SystemAlarm")
public class SystemAlarmPlugin extends Plugin {

    @PluginMethod
    public void setAlarm(PluginCall call) {
        Long at = call.getLong("at");
        if (at == null || at <= 0) {
            call.reject("缺少提醒时间");
            return;
        }
        String title = call.getString("title", "二课提醒");
        Boolean skipUiObj = call.getBoolean("skipUi", false);
        boolean skipUi = skipUiObj != null && skipUiObj;

        Calendar c = Calendar.getInstance();
        c.setTimeInMillis(at);

        Intent intent = new Intent(AlarmClock.ACTION_SET_ALARM);
        intent.putExtra(AlarmClock.EXTRA_HOUR, c.get(Calendar.HOUR_OF_DAY));
        intent.putExtra(AlarmClock.EXTRA_MINUTES, c.get(Calendar.MINUTE));
        intent.putExtra(AlarmClock.EXTRA_MESSAGE, title);
        intent.putExtra(AlarmClock.EXTRA_SKIP_UI, skipUi);
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);

        try {
            getContext().startActivity(intent);
            call.resolve();
        } catch (Exception e) {
            // 有些 ROM 精简了时钟应用，没有这个 Activity
            call.reject("无法打开系统时钟：" + e.getMessage());
        }
    }
}
