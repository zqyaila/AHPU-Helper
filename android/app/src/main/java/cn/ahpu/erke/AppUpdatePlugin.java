package cn.ahpu.erke;

import android.content.ClipData;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;

import androidx.core.content.FileProvider;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.BufferedInputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/**
 * 「检查更新」相关原生能力：
 *  - env：构建类型（dev 才有多用户功能）；
 *  - downloadAndInstall：在应用内下载新 APK（带进度事件 downloadProgress）并调起系统安装器，不再跳浏览器；
 *  - openUrl：兜底打开链接。
 */
@CapacitorPlugin(name = "AppUpdate")
public class AppUpdatePlugin extends Plugin {

    /**
     * 构建类型。多用户（账号切换、共同报名、共同签到）只在 debug 包里保留，
     * 正式包一律单用户——这条开关就在这儿，别在 JS 里猜。
     */
    @PluginMethod
    public void env(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("debug", BuildConfig.DEBUG);
        ret.put("versionName", BuildConfig.VERSION_NAME);
        ret.put("versionCode", BuildConfig.VERSION_CODE);
        call.resolve(ret);
    }

    @PluginMethod
    public void openUrl(PluginCall call) {
        String url = call.getString("url");
        if (url == null || url.isEmpty()) {
            call.reject("缺少链接");
            return;
        }
        try {
            Intent i = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(i);
            call.resolve();
        } catch (Exception e) {
            call.reject("无法打开链接：" + e.getMessage());
        }
    }

    /**
     * 应用内下载 APK 并调起安装器。
     * 下载到 cacheDir/updates，用 FileProvider 授权给系统安装器；
     * 过程通过 downloadProgress 事件上报 { received, total, percent }。
     */
    @PluginMethod
    public void downloadAndInstall(PluginCall call) {
        String urlStr = call.getString("url");
        if (urlStr == null || urlStr.isEmpty()) {
            call.reject("缺少下载链接");
            return;
        }
        String rawName = call.getString("name", "update.apk");
        String name = rawName == null ? "update.apk" : rawName.replaceAll("[^A-Za-z0-9._-]", "_");
        if (!name.toLowerCase().endsWith(".apk")) name += ".apk";
        final String fileName = name;
        final Context ctx = getContext();

        // Android 8+ 需要用户允许「安装未知应用」，没允许时先带到系统开关页
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            if (!ctx.getPackageManager().canRequestPackageInstalls()) {
                try {
                    Intent i = new Intent(
                        Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        Uri.parse("package:" + ctx.getPackageName())
                    );
                    i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    ctx.startActivity(i);
                } catch (Exception ignored) {
                    /* 个别 ROM 没有该页面，下面直接报错 */
                }
                call.reject("请先允许本应用「安装未知应用」，返回后再点一次「立即更新」");
                return;
            }
        }

        final Handler main = new Handler(Looper.getMainLooper());
        new Thread(() -> {
            HttpURLConnection conn = null;
            InputStream in = null;
            FileOutputStream out = null;
            try {
                File dir = new File(ctx.getCacheDir(), "updates");
                if (!dir.exists() && !dir.mkdirs()) throw new Exception("无法创建下载目录");
                File tmp = new File(dir, fileName + ".tmp");
                File apk = new File(dir, fileName);
                if (tmp.exists()) tmp.delete();
                if (apk.exists()) apk.delete();

                URL url = new URL(urlStr);
                conn = (HttpURLConnection) url.openConnection();
                conn.setInstanceFollowRedirects(true);
                conn.setConnectTimeout(20000);
                conn.setReadTimeout(30000);
                conn.setRequestProperty("Accept", "*/*");
                conn.setRequestProperty("Accept-Encoding", "identity");
                int code = conn.getResponseCode();
                if (code != HttpURLConnection.HTTP_OK && code != HttpURLConnection.HTTP_PARTIAL) {
                    throw new Exception("下载失败：HTTP " + code);
                }
                long total = conn.getContentLengthLong();
                in = new BufferedInputStream(conn.getInputStream());
                out = new FileOutputStream(tmp);
                byte[] buf = new byte[16 * 1024];
                long got = 0;
                long lastNotify = 0;
                int n;
                while ((n = in.read(buf)) > 0) {
                    out.write(buf, 0, n);
                    got += n;
                    long now = System.currentTimeMillis();
                    if (now - lastNotify >= 120) {
                        lastNotify = now;
                        final long g = got;
                        final long t = total;
                        JSObject p = new JSObject();
                        p.put("received", g);
                        p.put("total", t);
                        if (t > 0) p.put("percent", Math.min(100, (int) Math.round(g * 100.0 / t)));
                        main.post(() -> notifyListeners("downloadProgress", p));
                    }
                }
                out.flush();
                out.close();
                out = null;
                in.close();
                in = null;
                if (got <= 0) throw new Exception("下载到的安装包为空");
                if (!tmp.renameTo(apk)) throw new Exception("保存安装包失败");

                final long size = got;
                main.post(() -> {
                    try {
                        JSObject p = new JSObject();
                        p.put("received", size);
                        p.put("total", size);
                        p.put("percent", 100);
                        notifyListeners("downloadProgress", p);
                        Uri uri = FileProvider.getUriForFile(ctx, ctx.getPackageName() + ".fileprovider", apk);
                        Intent i = new Intent(Intent.ACTION_VIEW);
                        i.setDataAndType(uri, "application/vnd.android.package-archive");
                        i.setClipData(ClipData.newRawUri("apk", uri));
                        i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                        ctx.startActivity(i);
                        call.resolve();
                    } catch (Exception e) {
                        call.reject("打开安装器失败：" + e.getMessage());
                    }
                });
            } catch (Exception e) {
                if (out != null) try { out.close(); } catch (Exception ignored) {}
                if (in != null) try { in.close(); } catch (Exception ignored) {}
                if (conn != null) conn.disconnect();
                final String msg = e.getMessage() == null ? "下载失败" : e.getMessage();
                main.post(() -> call.reject(msg));
            }
        }, "erke-apk-download").start();
    }
}
