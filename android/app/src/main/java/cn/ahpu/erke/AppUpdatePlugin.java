package cn.ahpu.erke;

import android.app.ActivityManager;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.ClipData;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;

import androidx.core.app.NotificationCompat;
import androidx.core.content.FileProvider;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.RandomAccessFile;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.List;
import java.util.Locale;

/**
 * 「检查更新」相关原生能力：
 *  - env：构建类型（dev 才有多用户功能）；
 *  - startDownload：多线程分块（Range）+ 断点续传下载新 APK，独立后台线程，可后台继续、可中断/继续；
 *  - pauseDownload / cancelDownload：中断下载（保留已下载分块，下次继续）；
 *  - getState：查询当前/上次下载进度（重启 App 后仍能续传）；
 *  - installDownloaded：安装已下载完成的 APK；
 *  - discardDownloaded：清掉已下载/未完成的缓存；
 *  - openUrl：兜底打开链接。
 * 下载过程：downloadProgress 事件 { name, version, received, total, percent, speed }，
 * 状态变化：downloadState 事件 { state: downloading|paused|done|error|idle, ... }；
 * 后台/切出 App 时用通知栏展示进度，完成后通知点击安装。
 */
@CapacitorPlugin(name = "AppUpdate")
public class AppUpdatePlugin extends Plugin {

    private static final String CHANNEL_ID = "erke_update";
    private static final int NOTIFY_ID = 0x45524b45;
    private static final int CHUNK_THREADS = 4;
    private static final long RESUME_MIN_BYTES = 256 * 1024;
    private static final String META_FILE = "update-state.json";
    private static final String UA = "Mozilla/5.0 (Linux; Android) ErkeUpdater";

    private static final Object LOCK = new Object();
    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    private static volatile AppUpdatePlugin INSTANCE;
    private static volatile DownloadTask task;
    private static volatile String state = "idle"; // idle | downloading | paused | done | error
    private static volatile String error = "";

    @Override
    public void load() {
        INSTANCE = this;
    }

    /** 构建类型。多用户（账号切换、共同报名、共同签到）只在 debug 包里保留。 */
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

    /** 旧名字保留：等价于 startDownload（立即返回，进度/结果走事件）。 */
    @PluginMethod
    public void downloadAndInstall(PluginCall call) {
        startDownload(call);
    }

    /** 开始或继续下载。首次调用会立刻返回 snapshot，后续进度走事件。 */
    @PluginMethod
    public void startDownload(PluginCall call) {
        String urlStr = call.getString("url");
        if (urlStr == null || urlStr.trim().isEmpty()) {
            call.reject("缺少下载链接");
            return;
        }
        final String url = urlStr.trim();
        final String name = cleanName(call.getString("name", "update.apk"));
        String ver = call.getString("version", "");
        final String version = ver == null ? "" : ver;
        String shaRaw = call.getString("sha256", "");
        final String sha256 = shaRaw == null ? "" : shaRaw.trim().toLowerCase(Locale.US);
        Object sizeObj = call.getData().opt("size");
        final long expectedSize = sizeObj instanceof Number ? ((Number) sizeObj).longValue() : 0L;
        final Context ctx = getContext().getApplicationContext();

        // Android 8+ 需要用户允许「安装未知应用」，没允许时先带到系统开关页
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !ctx.getPackageManager().canRequestPackageInstalls()) {
            try {
                Intent setting = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + ctx.getPackageName()));
                setting.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(setting);
            } catch (Exception ignored) {
            }
            call.reject("请先允许本应用「安装未知应用」，返回后再点一次「立即更新」");
            return;
        }

        synchronized (LOCK) {
            if (isAlive(task)) {
                call.resolve(snapshot(ctx));
                return;
            }
            JSONObject meta = readMeta(ctx);
            // 同一版本已下载完：直接返回 done，让用户安装
            if (meta != null && "done".equals(meta.optString("state"))
                    && url.equals(meta.optString("url")) && name.equals(meta.optString("name"))) {
                File apk = new File(updatesDir(ctx), name);
                if (apk.exists() && apk.length() > 0) {
                    call.resolve(snapshot(ctx));
                    return;
                }
            }
            DownloadTask t = new DownloadTask();
            t.ctx = ctx;
            t.url = url;
            t.name = name;
            t.version = version;
            t.dir = updatesDir(ctx);
            t.part = new File(t.dir, name + ".part");
            t.apk = new File(t.dir, name);
            t.meta = new File(t.dir, META_FILE);
            t.conns = new HttpURLConnection[0];
            t.sha256 = sha256;
            t.expectedSize = expectedSize;

            // 尝试读取上次未完成的分块状态（断点续传）
            if (meta != null && meta.optBoolean("chunked", false)
                    && url.equals(meta.optString("url")) && name.equals(meta.optString("name"))
                    && meta.optLong("total", 0) > 0 && t.part.exists()
                    && t.part.length() == meta.optLong("total", 0)) {
                try {
                    t.total = meta.optLong("total");
                    t.etag = meta.optString("etag", "");
                    t.chunked = true;
                    t.count = meta.optInt("count", 0);
                    JSONArray cs = meta.optJSONArray("start");
                    JSONArray ce = meta.optJSONArray("end");
                    JSONArray cd = meta.optJSONArray("done");
                    if (cs != null && ce != null && cd != null
                            && cs.length() == t.count && ce.length() == t.count && cd.length() == t.count) {
                        t.cStart = new long[t.count];
                        t.cEnd = new long[t.count];
                        t.cDone = new long[t.count];
                        for (int i = 0; i < t.count; i++) {
                            t.cStart[i] = cs.optLong(i);
                            t.cEnd[i] = ce.optLong(i);
                            t.cDone[i] = cd.optLong(i);
                        }
                        if (!validChunks(t)) {
                            t.cStart = null;
                            t.cEnd = null;
                            t.cDone = null;
                            t.total = 0;
                            t.chunked = false;
                        } else {
                            if (t.sha256.isEmpty()) t.sha256 = meta.optString("sha256", "");
                            if (t.expectedSize <= 0) t.expectedSize = meta.optLong("expectedSize", 0);
                        }
                    } else {
                        t.cStart = null;
                        t.cEnd = null;
                        t.cDone = null;
                        t.total = 0;
                        t.chunked = false;
                    }
                } catch (Exception ignored) {
                    t.cStart = null;
                    t.cEnd = null;
                    t.cDone = null;
                    t.total = 0;
                    t.chunked = false;
                }
            }

            task = t;
            state = "downloading";
            error = "";
            Thread th = new Thread(() -> worker(t), "erke-apk-update");
            t.monitor = th;
            th.start();
        }
        call.resolve(snapshot(ctx));
    }

    /** 中断下载：保留已下载部分（断点），之后点继续会接着下。 */
    @PluginMethod
    public void pauseDownload(PluginCall call) {
        requestPause();
        call.resolve(snapshot(getContext()));
    }

    @PluginMethod
    public void cancelDownload(PluginCall call) {
        requestPause();
        call.resolve(snapshot(getContext()));
    }

    @PluginMethod
    public void getState(PluginCall call) {
        call.resolve(snapshot(getContext()));
    }

    /** 安装已下载完成的更新包。 */
    @PluginMethod
    public void installDownloaded(PluginCall call) {
        final Context ctx = getContext().getApplicationContext();
        if (!ensureInstallPermission(ctx, call)) return;
        final File apk = doneApk(ctx);
        if (apk == null || !apk.exists() || apk.length() <= 0) {
            call.reject("还没有下载完成的更新包，请先更新");
            return;
        }
        JSONObject m = readMeta(ctx);
        if (m != null) {
            boolean ok = true;
            try {
                long exp = m.optLong("expectedSize", 0);
                if (exp > 0 && apk.length() != exp) ok = false;
                String sha = m.optString("sha256", "");
                if (ok && !sha.isEmpty() && !sha.equalsIgnoreCase(sha256Of(apk))) ok = false;
            } catch (Exception e) {
                ok = false;
            }
            if (!ok) {
                try { apk.delete(); } catch (Exception ignored) {}
                try { new File(updatesDir(ctx), META_FILE).delete(); } catch (Exception ignored) {}
                call.reject("安装包校验失败，已删除损坏文件，请重新更新");
                return;
            }
        }
        MAIN.post(() -> {
            try {
                openInstaller(ctx, apk);
                JSObject ret = new JSObject();
                ret.put("opened", true);
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("打开安装器失败：" + e.getMessage());
            }
        });
    }

    /** 删除已下载/未完成的更新缓存。 */
    @PluginMethod
    public void discardDownloaded(PluginCall call) {
        final Context ctx = getContext().getApplicationContext();
        synchronized (LOCK) {
            if (isAlive(task)) {
                call.reject("正在下载中，不能清除");
                return;
            }
            JSONObject meta = readMeta(ctx);
            File dir = updatesDir(ctx);
            String name = meta != null ? cleanName(meta.optString("name", "")) : "";
            if (!name.isEmpty()) {
                new File(dir, name).delete();
                new File(dir, name + ".part").delete();
            }
            new File(dir, META_FILE).delete();
            task = null;
            state = "idle";
            error = "";
        }
        cancelNotification(ctx);
        call.resolve(snapshot(ctx));
    }

    // ===================== 内部实现 =====================

    private static void requestPause() {
        synchronized (LOCK) {
            DownloadTask t = task;
            if (t != null && t.monitor != null && t.monitor.isAlive()) {
                t.pause = true;
                disconnectConns(t);
            }
        }
    }

    private static boolean isAlive(DownloadTask t) {
        return t != null && t.monitor != null && t.monitor.isAlive() && "downloading".equals(state);
    }

    static class DownloadTask {
        Context ctx;
        String url, name, version;
        File dir, part, apk, meta;
        long total;
        String etag = "";
        String sha256 = "";
        long expectedSize = 0;
        String serverEtag = "";
        long serverTotal;
        boolean rangeOk;
        boolean chunked;
        int count;
        long[] cStart, cEnd, cDone;
        volatile boolean pause;
        volatile boolean abort;
        volatile String err = "";
        volatile HttpURLConnection[] conns;
        volatile Thread monitor;
        volatile long speed;
        long lastNotifyUi;
    }

    private static File updatesDir(Context ctx) {
        File d = new File(ctx.getCacheDir(), "updates");
        if (!d.exists()) d.mkdirs();
        return d;
    }

    private static String cleanName(String raw) {
        String s = raw == null ? "update.apk" : raw.replaceAll("[^A-Za-z0-9._-]", "_");
        if (!s.toLowerCase().endsWith(".apk")) s += ".apk";
        return s;
    }

    private static long sumDone(DownloadTask t) {
        if (t.cDone == null) return 0;
        long s = 0;
        for (long x : t.cDone) s += x;
        return s;
    }

    private static boolean validChunks(DownloadTask t) {
        if (!t.chunked || t.count <= 0 || t.cStart == null || t.cEnd == null || t.cDone == null) return false;
        if (t.cStart.length != t.count || t.cEnd.length != t.count || t.cDone.length != t.count) return false;
        long expect = 0;
        for (int i = 0; i < t.count; i++) {
            if (t.cStart[i] != expect) return false;
            if (t.cEnd[i] <= t.cStart[i] || t.cEnd[i] > t.total) return false;
            if (t.cDone[i] < 0 || t.cDone[i] > t.cEnd[i] - t.cStart[i]) return false;
            expect = t.cEnd[i];
        }
        return expect == t.total;
    }

    private static void disconnectConns(DownloadTask t) {
        HttpURLConnection[] cs = t.conns;
        if (cs == null) return;
        for (HttpURLConnection c : cs) {
            if (c != null) {
                try { c.disconnect(); } catch (Exception ignored) {}
            }
        }
    }

    /** 探测服务器是否支持 Range 与总大小。 */
    private static void probe(DownloadTask t) throws IOException {
        t.rangeOk = false;
        t.serverTotal = 0;
        t.serverEtag = "";
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL(t.url).openConnection();
            c.setRequestMethod("HEAD");
            c.setConnectTimeout(15000);
            c.setReadTimeout(20000);
            c.setInstanceFollowRedirects(true);
            c.setRequestProperty("Accept", "*/*");
            c.setRequestProperty("Accept-Encoding", "identity");
            c.setRequestProperty("User-Agent", UA);
            int code = c.getResponseCode();
            if (code >= 200 && code < 400) {
                long len = c.getContentLengthLong();
                String ar = c.getHeaderField("Accept-Ranges");
                String et = c.getHeaderField("ETag");
                if (len > 0) {
                    t.serverTotal = len;
                    t.serverEtag = et == null ? "" : et;
                    if (ar != null && ar.toLowerCase().contains("bytes")) t.rangeOk = true;
                }
            }
        } catch (Exception ignored) {
        } finally {
            if (c != null) try { c.disconnect(); } catch (Exception ignored) {}
        }
        if (t.serverTotal <= 0 || !t.rangeOk) {
            // HEAD 不可用或没给 Accept-Ranges：用 Range: 0-0 再确认
            HttpURLConnection g = null;
            try {
                g = (HttpURLConnection) new URL(t.url).openConnection();
                g.setConnectTimeout(15000);
                g.setReadTimeout(20000);
                g.setInstanceFollowRedirects(true);
                g.setRequestProperty("Range", "bytes=0-0");
                g.setRequestProperty("Accept", "*/*");
                g.setRequestProperty("Accept-Encoding", "identity");
                g.setRequestProperty("User-Agent", UA);
                int code = g.getResponseCode();
                if (code == 206) {
                    String cr = g.getHeaderField("Content-Range");
                    if (cr != null) {
                        int slash = cr.lastIndexOf('/');
                        if (slash >= 0) {
                            try {
                                long len = Long.parseLong(cr.substring(slash + 1).trim());
                                if (len > 0) {
                                    t.serverTotal = len;
                                    t.rangeOk = true;
                                    String et = g.getHeaderField("ETag");
                                    if (et != null && !et.isEmpty()) t.serverEtag = et;
                                }
                            } catch (Exception ignored) {}
                        }
                    }
                } else if (code == 200 && t.serverTotal <= 0) {
                    long len = g.getContentLengthLong();
                    if (len > 0) t.serverTotal = len;
                    String et = g.getHeaderField("ETag");
                    if (et != null && !et.isEmpty()) t.serverEtag = et;
                }
            } catch (Exception ignored) {
            } finally {
                if (g != null) try { g.disconnect(); } catch (Exception ignored) {}
            }
        }
        if (t.serverTotal <= 0) {
            throw new IOException("连不上更新服务器，请检查网络后重试");
        }
    }

    private static void initChunks(DownloadTask t) throws IOException {
        t.total = t.serverTotal;
        t.etag = t.serverEtag;
        t.chunked = true;
        int n = t.total >= RESUME_MIN_BYTES ? CHUNK_THREADS : 1;
        long size = (t.total + n - 1) / n;
        long[] st = new long[n], en = new long[n], dn = new long[n];
        int cnt = 0;
        for (int i = 0; i < n; i++) {
            long s = i * size;
            long e = Math.min(t.total, (i + 1) * size);
            if (e <= s) continue;
            st[cnt] = s; en[cnt] = e; dn[cnt] = 0; cnt++;
        }
        t.cStart = new long[cnt];
        t.cEnd = new long[cnt];
        t.cDone = new long[cnt];
        System.arraycopy(st, 0, t.cStart, 0, cnt);
        System.arraycopy(en, 0, t.cEnd, 0, cnt);
        System.arraycopy(dn, 0, t.cDone, 0, cnt);
        t.count = cnt;
        try (RandomAccessFile raf = new RandomAccessFile(t.part, "rw")) {
            raf.setLength(t.total);
        }
        saveMeta(t, "downloading");
    }

    private static void worker(DownloadTask t) {
        try {
            emitState(t, "downloading", sumDone(t), "");
            probe(t);
            if (t.pause) { handlePaused(t, 0); return; }
            if (t.expectedSize > 0 && t.serverTotal != t.expectedSize) {
                corruptFail(t, "更新包大小与清单不一致，请稍后重试");
                return;
            }
            boolean resumed = t.chunked && validChunks(t)
                    && t.total == t.serverTotal
                    && (t.etag.isEmpty() || t.serverEtag.isEmpty() || t.etag.equals(t.serverEtag));
            if (!t.rangeOk || !resumed) {
                initChunks(t);
            }
            emitProgress(t, sumDone(t));
            runChunked(t);
        } catch (Exception e) {
            if (t.pause) { handlePaused(t, sumDone(t)); return; }
            fail(t, e.getMessage() == null || e.getMessage().isEmpty() ? "下载失败，请稍后再试" : e.getMessage(), sumDone(t));
        }
    }

    private static void runChunked(final DownloadTask t) {
        int n = t.count;
        t.conns = new HttpURLConnection[n];
        Thread[] workers = new Thread[n];
        boolean success = false;
        long rec = 0;
        try (RandomAccessFile raf = new RandomAccessFile(t.part, "rw")) {
            if (raf.length() != t.total) raf.setLength(t.total);
            for (int i = 0; i < n; i++) {
                final int idx = i;
                Thread w = new Thread(() -> chunkWorker(t, raf, idx), "erke-apk-chunk-" + i);
                workers[i] = w;
                w.start();
            }
            long lastUi = 0, lastSave = System.currentTimeMillis();
            long lastRec = sumDone(t), lastTime = System.currentTimeMillis();
            while (true) {
                boolean alive = false;
                for (Thread w : workers) {
                    if (w != null && w.isAlive()) { alive = true; break; }
                }
                rec = sumDone(t);
                long now = System.currentTimeMillis();
                if (now - lastUi >= 150) {
                    long dt = Math.max(1, now - lastTime);
                    t.speed = (long) ((rec - lastRec) * 1000.0 / dt);
                    lastRec = rec;
                    lastTime = now;
                    lastUi = now;
                    emitProgress(t, rec);
                    if (now - t.lastNotifyUi >= 450) {
                        t.lastNotifyUi = now;
                        notifyProgress(t, rec);
                    }
                }
                if (now - lastSave >= 900) {
                    lastSave = now;
                    if (!t.pause && !t.abort) saveMeta(t, "downloading");
                }
                if (!alive) break;
                try { Thread.sleep(80); } catch (InterruptedException ignored) { break; }
            }
            rec = sumDone(t);
            success = !t.pause && !t.abort && rec >= t.total;
        } catch (Exception e) {
            if (t.pause) { handlePaused(t, sumDone(t)); return; }
            fail(t, e.getMessage() == null || e.getMessage().isEmpty() ? "下载失败，请稍后再试" : e.getMessage(), sumDone(t));
            return;
        }
        if (t.pause) {
            handlePaused(t, sumDone(t));
            return;
        }
        if (!success) {
            String msg = (t.err == null || t.err.isEmpty()) ? "下载不完整，请重试" : t.err;
            fail(t, msg, sumDone(t));
            return;
        }
        try {
            if (t.expectedSize > 0 && t.part.length() != t.expectedSize) {
                corruptFail(t, "更新包大小校验失败，已删除损坏文件，请重试");
                return;
            }
            if (!t.sha256.isEmpty()) {
                String actual = sha256Of(t.part);
                if (!t.sha256.equalsIgnoreCase(actual)) {
                    corruptFail(t, "更新包校验失败（SHA-256 不匹配），已删除损坏文件，请重试");
                    return;
                }
            }
            if (t.apk.exists()) t.apk.delete();
            if (!t.part.renameTo(t.apk)) throw new IOException("保存安装包失败");
            t.total = rec;
            onDone(t);
        } catch (Exception e) {
            fail(t, e.getMessage() == null ? "保存安装包失败" : e.getMessage(), rec);
        }
    }

    /** 校验失败：删除损坏的下载文件与断点，强制下次重新下载 */
    private static void corruptFail(DownloadTask t, String msg) {
        try { if (t.part.exists()) t.part.delete(); } catch (Exception ignored) {}
        try { if (t.apk.exists()) t.apk.delete(); } catch (Exception ignored) {}
        try { if (t.meta.exists()) t.meta.delete(); } catch (Exception ignored) {}
        state = "error";
        error = msg;
        t.speed = 0;
        emitState(t, "error", 0, msg);
        cancelNotification(t.ctx);
    }

    private static String sha256Of(File f) throws IOException {
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            try (InputStream in = new BufferedInputStream(new FileInputStream(f), 64 * 1024)) {
                byte[] buf = new byte[64 * 1024];
                int n;
                while ((n = in.read(buf)) > 0) md.update(buf, 0, n);
            }
            byte[] out = md.digest();
            StringBuilder sb = new StringBuilder(out.length * 2);
            for (byte b : out) sb.append(String.format(Locale.US, "%02x", b & 0xff));
            return sb.toString();
        } catch (IOException e) {
            throw e;
        } catch (Exception e) {
            throw new IOException("校验安装包失败：" + e.getMessage());
        }
    }

    private static void chunkWorker(DownloadTask t, RandomAccessFile raf, int idx) {
        long len = t.cEnd[idx] - t.cStart[idx];
        int attempts = 0;
        long lastProgress = t.cDone[idx];
        while (!t.pause && !t.abort && t.cDone[idx] < len) {
            long from = t.cStart[idx] + t.cDone[idx];
            long to = t.cEnd[idx] - 1;
            HttpURLConnection c = null;
            InputStream in = null;
            try {
                c = (HttpURLConnection) new URL(t.url).openConnection();
                c.setConnectTimeout(15000);
                c.setReadTimeout(25000);
                c.setInstanceFollowRedirects(true);
                c.setRequestProperty("Range", "bytes=" + from + "-" + to);
                c.setRequestProperty("Accept", "*/*");
                c.setRequestProperty("Accept-Encoding", "identity");
                c.setRequestProperty("User-Agent", UA);
                t.conns[idx] = c;
                int code = c.getResponseCode();
                if (code != 206) {
                    throw new IOException("下载失败：HTTP " + code);
                }
                in = new BufferedInputStream(c.getInputStream(), 32 * 1024);
                byte[] buf = new byte[32 * 1024];
                while (!t.pause && !t.abort) {
                    int n = in.read(buf);
                    if (n <= 0) break;
                    long remain = len - t.cDone[idx];
                    if (remain <= 0) break;
                    if (n > remain) n = (int) remain;
                    long pos = t.cStart[idx] + t.cDone[idx];
                    synchronized (raf) {
                        raf.seek(pos);
                        raf.write(buf, 0, n);
                    }
                    t.cDone[idx] += n;
                }
                if (t.pause || t.abort) break;
                if (t.cDone[idx] >= len) return;
                throw new IOException("连接中断");
            } catch (Exception e) {
                if (t.pause || t.abort) break;
                if (t.cDone[idx] > lastProgress) {
                    lastProgress = t.cDone[idx];
                    attempts = 0;
                }
                attempts++;
                if (attempts >= 6) {
                    t.err = e.getMessage() == null || e.getMessage().isEmpty() ? "下载失败，请重试" : e.getMessage();
                    t.abort = true;
                    disconnectConns(t);
                    return;
                }
                try { Thread.sleep(500L * attempts); } catch (InterruptedException ignored) { break; }
            } finally {
                if (in != null) try { in.close(); } catch (Exception ignored) {}
                if (c != null) try { c.disconnect(); } catch (Exception ignored) {}
                if (t.conns != null && idx < t.conns.length) t.conns[idx] = null;
            }
        }
    }

    private static void handlePaused(DownloadTask t, long rec) {
        state = "paused";
        error = "";
        t.speed = 0;
        saveMeta(t, "paused");
        emitState(t, "paused", rec, "");
        cancelNotification(t.ctx);
    }

    private static void fail(DownloadTask t, String msg, long rec) {
        state = "error";
        error = msg;
        t.speed = 0;
        // 中断时保留已下载分块（状态记 paused），下次重试从断点继续
        saveMeta(t, "paused");
        emitState(t, "error", rec, msg);
        cancelNotification(t.ctx);
    }

    private static void onDone(final DownloadTask t) {
        state = "done";
        error = "";
        t.speed = 0;
        saveMeta(t, "done");
        emitProgress(t, t.total);
        emitState(t, "done", t.total, "");
        final Context ctx = t.ctx;
        MAIN.post(() -> {
            try {
                showDoneNotification(ctx, t);
            } catch (Exception ignored) {}
            try {
                if (isForeground(ctx)) openInstaller(ctx, t.apk);
            } catch (Exception ignored) {}
        });
    }

    private static File doneApk(Context ctx) {
        JSONObject meta = readMeta(ctx);
        if (meta == null) return null;
        if (!"done".equals(meta.optString("state"))) return null;
        String name = cleanName(meta.optString("name", ""));
        if (name.isEmpty()) return null;
        return new File(updatesDir(ctx), name);
    }

    // -------- 元数据持久化 --------

    private static void saveMeta(DownloadTask t, String st) {
        try {
            JSONObject o = new JSONObject();
            o.put("url", t.url);
            o.put("name", t.name);
            o.put("version", t.version);
            o.put("total", t.total);
            o.put("etag", t.etag);
            o.put("sha256", t.sha256);
            o.put("expectedSize", t.expectedSize);
            o.put("chunked", t.chunked);
            o.put("count", t.count);
            o.put("state", st);
            if (t.cStart != null) {
                JSONArray cs = new JSONArray(), ce = new JSONArray(), cd = new JSONArray();
                for (int i = 0; i < t.count; i++) {
                    cs.put(t.cStart[i]);
                    ce.put(t.cEnd[i]);
                    cd.put(t.cDone == null ? 0 : t.cDone[i]);
                }
                o.put("start", cs);
                o.put("end", ce);
                o.put("done", cd);
            }
            o.put("updatedAt", System.currentTimeMillis());
            File tmp = new File(t.dir, META_FILE + ".tmp");
            try (FileOutputStream fo = new FileOutputStream(tmp)) {
                fo.write(o.toString().getBytes(StandardCharsets.UTF_8));
            }
            if (t.meta.exists()) t.meta.delete();
            tmp.renameTo(t.meta);
        } catch (Exception ignored) {
        }
    }

    private static JSONObject readMeta(Context ctx) {
        try {
            File f = new File(updatesDir(ctx), META_FILE);
            if (!f.exists() || f.length() == 0) return null;
            byte[] buf = new byte[(int) f.length()];
            try (InputStream in = new java.io.FileInputStream(f)) {
                int off = 0;
                while (off < buf.length) {
                    int n = in.read(buf, off, buf.length - off);
                    if (n <= 0) break;
                    off += n;
                }
            }
            return new JSONObject(new String(buf, StandardCharsets.UTF_8));
        } catch (Exception e) {
            return null;
        }
    }

    private static JSObject snapshot(Context ctx) {
        JSObject o = new JSObject();
        synchronized (LOCK) {
            DownloadTask t = task;
            if (isAlive(t)) {
                long rec = sumDone(t);
                long tot = t.total;
                o.put("state", state);
                o.put("url", t.url);
                o.put("name", t.name);
                o.put("version", t.version);
                o.put("total", tot);
                o.put("received", rec);
                o.put("percent", tot > 0 ? Math.min(100, Math.round(rec * 100.0 / tot)) : 0);
                o.put("speed", t.speed);
                o.put("error", error);
                o.put("downloaded", false);
                return o;
            }
            JSONObject m = readMeta(ctx);
            if (m != null) {
                String name = cleanName(m.optString("name", ""));
                String st = m.optString("state", "paused");
                long tot = m.optLong("total", 0);
                File dir = updatesDir(ctx);
                File apk = new File(dir, name);
                File part = new File(dir, name + ".part");
                if ("done".equals(st) && apk.exists() && apk.length() > 0) {
                    o.put("state", "done");
                    o.put("url", m.optString("url", ""));
                    o.put("name", name);
                    o.put("version", m.optString("version", ""));
                    o.put("total", apk.length());
                    o.put("received", apk.length());
                    o.put("percent", 100);
                    o.put("speed", 0);
                    o.put("error", "");
                    o.put("downloaded", true);
                    return o;
                }
                if (part.exists() && tot > 0) {
                    long rec = 0;
                    JSONArray cd = m.optJSONArray("done");
                    if (cd != null) for (int i = 0; i < cd.length(); i++) rec += cd.optLong(i);
                    if (rec > tot) rec = tot;
                    o.put("state", "paused");
                    o.put("url", m.optString("url", ""));
                    o.put("name", name);
                    o.put("version", m.optString("version", ""));
                    o.put("total", tot);
                    o.put("received", rec);
                    o.put("percent", Math.min(100, Math.round(rec * 100.0 / tot)));
                    o.put("speed", 0);
                    o.put("error", "");
                    o.put("downloaded", false);
                    return o;
                }
            }
        }
        o.put("state", "idle");
        return o;
    }

    // -------- 事件 --------

    private static void postEvent(String event, JSObject payload) {
        MAIN.post(() -> {
            AppUpdatePlugin p = INSTANCE;
            if (p == null) return;
            try { p.notifyListeners(event, payload); } catch (Exception ignored) {}
        });
    }

    private static void emitProgress(DownloadTask t, long rec) {
        JSObject o = new JSObject();
        o.put("name", t.name);
        o.put("version", t.version);
        o.put("received", rec);
        o.put("total", t.total);
        o.put("percent", t.total > 0 ? Math.min(100, Math.round(rec * 100.0 / t.total)) : 0);
        o.put("speed", t.speed);
        postEvent("downloadProgress", o);
    }

    private static void emitState(DownloadTask t, String st, long rec, String msg) {
        JSObject o = new JSObject();
        o.put("state", st);
        o.put("url", t.url);
        o.put("name", t.name);
        o.put("version", t.version);
        o.put("total", t.total);
        o.put("received", rec);
        o.put("percent", t.total > 0 ? Math.min(100, Math.round(rec * 100.0 / t.total)) : 0);
        o.put("speed", t.speed);
        o.put("error", msg == null ? "" : msg);
        o.put("downloaded", "done".equals(st));
        postEvent("downloadState", o);
    }

    // -------- 通知栏 --------

    private static void ensureChannel(Context ctx) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null && nm.getNotificationChannel(CHANNEL_ID) == null) {
                NotificationChannel ch = new NotificationChannel(CHANNEL_ID, "应用更新", NotificationManager.IMPORTANCE_LOW);
                ch.setShowBadge(false);
                nm.createNotificationChannel(ch);
            }
        }
    }

    private static boolean canNotify(Context ctx) {
        try {
            if (Build.VERSION.SDK_INT >= 33
                    && ctx.checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                return false;
            }
            NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
            return nm != null && nm.areNotificationsEnabled();
        } catch (Exception e) {
            return false;
        }
    }

    private static PendingIntent openAppIntent(Context ctx) {
        Intent i = ctx.getPackageManager().getLaunchIntentForPackage(ctx.getPackageName());
        if (i == null) i = new Intent();
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
        return PendingIntent.getActivity(ctx, 100, i, flags);
    }

    private static PendingIntent installPendingIntent(Context ctx, File apk) {
        Uri uri = FileProvider.getUriForFile(ctx, ctx.getPackageName() + ".fileprovider", apk);
        Intent i = new Intent(Intent.ACTION_VIEW);
        i.setDataAndType(uri, "application/vnd.android.package-archive");
        i.setClipData(ClipData.newRawUri("apk", uri));
        i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
        return PendingIntent.getActivity(ctx, 101, i, flags);
    }

    private static void notifyProgress(DownloadTask t, long rec) {
        if (!canNotify(t.ctx)) return;
        try {
            ensureChannel(t.ctx);
            int pct = t.total > 0 ? (int) Math.min(100, rec * 100 / t.total) : 0;
            String text = pct + "%" + (t.speed > 0 ? " · " + fmtSpeed(t.speed) : "");
            NotificationCompat.Builder b = new NotificationCompat.Builder(t.ctx, CHANNEL_ID)
                    .setSmallIcon(android.R.drawable.stat_sys_download)
                    .setContentTitle("正在更新徽程小助手")
                    .setContentText(text)
                    .setProgress(100, pct, t.total <= 0)
                    .setOngoing(true)
                    .setOnlyAlertOnce(true)
                    .setSilent(true)
                    .setPriority(NotificationCompat.PRIORITY_LOW)
                    .setContentIntent(openAppIntent(t.ctx));
            NotificationManager nm = (NotificationManager) t.ctx.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) nm.notify(NOTIFY_ID, b.build());
        } catch (Exception ignored) {
        }
    }

    private static void showDoneNotification(Context ctx, DownloadTask t) {
        if (!canNotify(ctx)) return;
        ensureChannel(ctx);
        NotificationCompat.Builder b = new NotificationCompat.Builder(ctx, CHANNEL_ID)
                .setSmallIcon(android.R.drawable.stat_sys_download_done)
                .setContentTitle("更新已下载完成")
                .setContentText("点击安装" + (t.version.isEmpty() ? "" : " v" + t.version))
                .setAutoCancel(true)
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setContentIntent(installPendingIntent(ctx, t.apk));
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) nm.notify(NOTIFY_ID, b.build());
    }

    private static void cancelNotification(Context ctx) {
        try {
            NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) nm.cancel(NOTIFY_ID);
        } catch (Exception ignored) {
        }
    }

    private static String fmtSpeed(long bps) {
        if (bps <= 0) return "";
        if (bps >= 1024 * 1024) return String.format(java.util.Locale.US, "%.1f MB/s", bps / 1048576.0);
        return Math.max(1, bps / 1024) + " KB/s";
    }

    // -------- 安装器 --------

    private static boolean ensureInstallPermission(Context ctx, PluginCall call) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !ctx.getPackageManager().canRequestPackageInstalls()) {
            try {
                Intent i = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + ctx.getPackageName()));
                i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(i);
            } catch (Exception ignored) {
            }
            call.reject("请先允许本应用「安装未知应用」，返回后再点一次安装");
            return false;
        }
        return true;
    }

    private static void openInstaller(Context ctx, File apk) {
        Uri uri = FileProvider.getUriForFile(ctx, ctx.getPackageName() + ".fileprovider", apk);
        Intent i = new Intent(Intent.ACTION_VIEW);
        i.setDataAndType(uri, "application/vnd.android.package-archive");
        i.setClipData(ClipData.newRawUri("apk", uri));
        i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
        ctx.startActivity(i);
    }

    private static boolean isForeground(Context ctx) {
        try {
            ActivityManager am = (ActivityManager) ctx.getSystemService(Context.ACTIVITY_SERVICE);
            if (am == null) return false;
            List<ActivityManager.RunningAppProcessInfo> ps = am.getRunningAppProcesses();
            if (ps != null) {
                int myPid = android.os.Process.myPid();
                for (ActivityManager.RunningAppProcessInfo p : ps) {
                    if (p.pid == myPid) {
                        return p.importance <= ActivityManager.RunningAppProcessInfo.IMPORTANCE_VISIBLE;
                    }
                }
            }
        } catch (Exception ignored) {
        }
        return false;
    }
}
