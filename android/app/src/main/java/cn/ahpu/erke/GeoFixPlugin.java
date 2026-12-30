package cn.ahpu.erke;

import android.Manifest;
import android.content.Context;
import android.content.pm.PackageManager;
import android.location.Location;
import android.location.LocationManager;
import android.os.Build;
import android.os.Looper;

import androidx.core.app.ActivityCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.PermissionState;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

/**
 * 取一次当前位置（销假要带经纬度）。
 *
 * 为什么不用 WebView 的 navigator.geolocation：它依赖 WebView 的定位回调和运行时授权，
 * 国产 ROM 上经常直接失败或永远不回调；这里走系统 LocationManager 更可控。
 *
 * 策略：先拿 GPS 的"最近已知位置"（往往秒回），没有或有但超过 2 分钟，再单次请求更新，
 * 最多等 12 秒。定位不准也没关系——宿舍销假只需要一个可用的点。
 */
@CapacitorPlugin(
    name = "GeoFix",
    permissions = {
        @Permission(
            alias = "location",
            strings = { Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION }
        )
    }
)
public class GeoFixPlugin extends Plugin {

    @PluginMethod
    public void get(PluginCall call) {
        if (getPermissionState("location") != PermissionState.GRANTED) {
            requestPermissionForAlias("location", call, "onLocationPermission");
            return;
        }
        doGet(call);
    }

    @PermissionCallback
    private void onLocationPermission(PluginCall call) {
        if (getPermissionState("location") != PermissionState.GRANTED) {
            call.reject("没有定位权限：请在系统设置里允许本应用使用位置信息");
            return;
        }
        doGet(call);
    }

    private void doGet(PluginCall call) {
        Context ctx = getContext();

        boolean fine = ActivityCompat.checkSelfPermission(ctx, Manifest.permission.ACCESS_FINE_LOCATION)
            == PackageManager.PERMISSION_GRANTED;
        boolean coarse = ActivityCompat.checkSelfPermission(ctx, Manifest.permission.ACCESS_COARSE_LOCATION)
            == PackageManager.PERMISSION_GRANTED;
        if (!fine && !coarse) {
            call.reject("没有定位权限，请在系统设置里允许本应用使用位置信息");
            return;
        }

        getBridge().execute(() -> {
            LocationManager lm = (LocationManager) ctx.getSystemService(Context.LOCATION_SERVICE);
            if (lm == null) {
                call.reject("系统没有定位服务");
                return;
            }

            Location best = null;
            for (String p : new String[] { LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER }) {
                try {
                    if (!lm.isProviderEnabled(p)) continue;
                    Location l = lm.getLastKnownLocation(p);
                    if (l != null && (best == null || l.getTime() > best.getTime())) best = l;
                } catch (SecurityException ignored) {
                    // 权限在运行中被收回，按没有处理
                }
            }

            if (best != null && System.currentTimeMillis() - best.getTime() < 120_000) {
                resolve(call, best);
                return;
            }

            // 没有新鲜位置：请求一次更新，12 秒超时后回退到旧位置
            final Location fallback = best;
            final boolean[] done = { false };
            android.location.LocationListener listener = new android.location.LocationListener() {
                @Override
                public void onLocationChanged(Location l) {
                    synchronized (done) {
                        if (done[0]) return;
                        done[0] = true;
                    }
                    resolve(call, l);
                }

                @Override
                public void onProviderDisabled(String provider) {}

                @Override
                public void onProviderEnabled(String provider) {}

                @Override
                public void onStatusChanged(String provider, int status, android.os.Bundle extras) {}
            };

            try {
                String provider = lm.isProviderEnabled(LocationManager.GPS_PROVIDER)
                    ? LocationManager.GPS_PROVIDER
                    : LocationManager.NETWORK_PROVIDER;
                lm.requestSingleUpdate(provider, listener, Looper.getMainLooper());
            } catch (Exception e) {
                if (fallback != null) resolve(call, fallback);
                else call.reject("无法请求定位：" + e.getMessage());
                return;
            }

            new Thread(() -> {
                try {
                    Thread.sleep(12_000);
                } catch (InterruptedException ignored) {
                    // 忽略
                }
                synchronized (done) {
                    if (done[0]) return;
                    done[0] = true;
                }
                if (fallback != null) resolve(call, fallback);
                else call.reject("定位超时（12 秒）：到窗边或室外再试，或改用保存的宿舍定位");
            }).start();
        });
    }

    private void resolve(PluginCall call, Location l) {
        JSObject o = new JSObject();
        o.put("lat", l.getLatitude());
        o.put("lng", l.getLongitude());
        o.put("accuracy", l.hasAccuracy() ? l.getAccuracy() : -1);
        o.put("at", l.getTime());
        if (Boolean.TRUE.equals(call.getBoolean("forApply"))) {
            o.put("systemVersion", Build.VERSION.RELEASE);
            o.put("model", Build.MODEL);
        }
        call.resolve(o);
    }
}
