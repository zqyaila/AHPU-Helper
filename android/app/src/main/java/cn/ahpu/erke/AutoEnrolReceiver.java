package cn.ahpu.erke;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;
import android.os.PowerManager;
import android.util.Log;

import androidx.core.app.NotificationCompat;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.Map;

/**
 * 闹钟到点后在这里真正提交报名。
 *
 * 请求头与网页层 client.ts 保持一致（UA / Referer / Origin / Cookie）：
 * 学校接口会看 Referer，缺了会被当成非法来源。
 *
 * 重试策略（与前端 autoEnrol.ts 对齐）：
 *   开抢后前 60 秒每 300ms 打一次，之后每 1 秒一次，
 *   直到成功、名额满、明确失败，或 5 分钟窗口结束。
 *
 * 为什么不是"排一堆闹钟"：AlarmManager 在 Doze 下对同一 App 的高频精确闹钟有限流，
 * 300ms 一个闹钟根本排不进去。所以做法是「一次唤醒 → 在广播里密集循环」，
 * 一轮最多跑 40 秒（后台广播的时限约 60 秒，留余量），
 * 没结果就链式重排 1 秒后再来一轮，直到窗口结束。
 *
 * 多账号：任务键是 `uid@acid`，结果里也带 uid，前端才知道这条结果属于谁。
 * 通知里会带账号名，两个人同时在抢时不会看串。
 */
public class AutoEnrolReceiver extends BroadcastReceiver {

    private static final String TAG = "AutoEnrol";
    private static final String HOST = "http://2ndc.ahpu.edu.cn";
    private static final String UA =
        "Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36";
    private static final String CHANNEL = "auto_enrol";

    /** 开抢后多久内还值得尝试 */
    private static final long WINDOW_MS = 5 * 60 * 1000L;
    /** 前 60 秒是密集阶段 */
    private static final long FAST_PHASE_MS = 60_000L;
    private static final long FAST_GAP_MS = 300L;
    private static final long SLOW_GAP_MS = 1000L;
    /** 一轮广播最多跑这么久：超过 60 秒会被系统判广播超时，留余量 */
    private static final long BURST_MS = 40_000L;
    /** 一轮跑完还没结果，隔这么久再拉一轮 */
    private static final long CHAIN_DELAY_MS = 1_000L;
    /** 报名请求的超时：服务器卡住时不能挂着不动，否则整个节奏被一次请求堵死 */
    private static final int CONNECT_TIMEOUT = 5_000;
    private static final int READ_TIMEOUT = 8_000;

    /** 服务端说"已经在名单里"＝成功 */
    private static final String[] DONE_WORDS = {"已报名", "重复报名", "已报过", "已在名单"};
    /** 再试也没用的失败 */
    private static final String[] FATAL_WORDS = {
        "名额", "已满", "人数", "报名已结束", "活动已结束", "已结束", "不在报名",
        "无权限", "不符合", "不可报名", "已达上限", "不存在", "参数"
    };
    /** 临时故障，必须继续试 */
    private static final String[] RETRY_WORDS = {
        "繁忙", "忙碌", "busy", "服务器", "系统异常", "系统错误", "系统忙",
        "稍后", "稍候", "请重试", "请再试", "重试", "超时", "网络", "timeout"
    };

    @Override
    public void onReceive(Context context, Intent intent) {
        String action = intent == null ? null : intent.getAction();

        // 重启 / 覆盖安装后闹钟全丢：重排闹钟，顺便把守护服务和心跳也拉起来
        if (Intent.ACTION_BOOT_COMPLETED.equals(action)
            || Intent.ACTION_MY_PACKAGE_REPLACED.equals(action)) {
            ReviveReceiver.onBoot(context.getApplicationContext());
            return;
        }
        if (action == null) return;

        final String acid = intent.getStringExtra("acid");
        if (acid == null || acid.isEmpty()) return;
        // 新闹钟带完整任务键（uid@acid）；旧闹钟没有，回退到旧的纯 acid 键
        String k = intent.getStringExtra("key");
        final String key = (k == null || k.isEmpty()) ? AutoEnrolPlugin.JOB_PREFIX + acid : k;
        final int slot = intent.getIntExtra("slot", AutoEnrolPlugin.SLOT_FIRST);
        final boolean warm = AutoEnrolPlugin.ACTION_WARM.equals(action);
        if (!warm && !AutoEnrolPlugin.ACTION_RUN.equals(action)) return;

        // 网络请求不能在 onReceive 里同步做，否则超过 10 秒会被系统判超时
        final PendingResult pending = goAsync();
        final Context app = context.getApplicationContext();
        new Thread(() -> {
            // 屏幕锁着的时候设备会很快重新睡过去，密集重试期间必须自己顶着
            PowerManager.WakeLock lock = null;
            try {
                PowerManager pm = (PowerManager) app.getSystemService(Context.POWER_SERVICE);
                if (pm != null) {
                    lock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "erke:autoenrol");
                    lock.setReferenceCounted(false);
                    lock.acquire(120_000L);
                }
            } catch (Exception ignored) {
                // 拿不到锁就照常跑，别因此中断报名
            }
            try {
                if (warm) {
                    runWarm(app, key, acid, slot);
                } else {
                    run(app, key, acid);
                }
            } catch (Throwable t) {
                Log.w(TAG, "auto enrol crashed", t);
            } finally {
                try {
                    if (lock != null && lock.isHeld()) lock.release();
                } catch (Exception ignored) {
                    // 锁释放失败不影响结果
                }
                pending.finish();
            }
        }, warm ? "auto-enrol-warm" : "auto-enrol").start();
    }

    /* ---------------- 开抢前：会话探活 ---------------- */

    /**
     * 开抢前探一次接口（-60/-30/-10/-3 分钟各一次）。
     * 一是把服务端会话续上（学校 session 空闲超时会作废，这是后台自动报名最常见的失败原因）；
     * 二是提前探明 cookie 是否已经失效——失效就立刻通知，用户还有时间手动救场。
     *
     * 后台没法真的"重新登录"（启动 Activity 会被系统拦），所以这里只探活 + 提醒；
     * 用户在 App 的收藏页点「刷新登录」那一路才是真正换新会话。
     */
    private void runWarm(Context ctx, String key, String acid, int slot) {
        SharedPreferences sp = AutoEnrolPlugin.prefs(ctx);
        String raw = sp.getString(key, null);
        if (raw == null) return; // 已被取消

        String uid;
        String cookie;
        String name;
        String account;
        long at;
        try {
            JSONObject job = new JSONObject(raw);
            uid = job.optString("uid");
            cookie = job.optString("cookie");
            name = job.optString("name");
            account = job.optString("account");
            at = job.optLong("at", 0);
        } catch (Exception e) {
            return;
        }
        if (uid.isEmpty() || cookie.isEmpty()) return;
        // 已经过了开抢时间就没必要再提醒登录了
        if (at > 0 && System.currentTimeMillis() > at + WINDOW_MS) return;

        String body;
        try {
            body = post(HOST + "/userService/getMem", "userId=" + enc(uid), cookie, CONNECT_TIMEOUT, READ_TIMEOUT);
        } catch (Exception e) {
            return; // 网络问题不打扰用户，真正的考验在开抢那一刻
        }
        if (body == null) return;

        String t = body.trim();
        boolean expired = t.startsWith("<");
        if (!expired) {
            try {
                JSONObject o = new JSONObject(t);
                // code 非 200 多半也是会话问题；但接口改版也会走到这里，只提示不吓人
                expired = o.optInt("code", 200) == 401;
            } catch (Exception ignored) {
                // 解析不了就当作正常，别误报
            }
        }
        if (!expired) return;

        String title = slot == AutoEnrolPlugin.SLOT_PREWARM
            ? "登录已失效，开抢会失败"
            : "登录已过期，自动报名将失败";
        String who = account == null || account.isEmpty() ? "" : "（" + account + "）";
        String text = who + (name == null || name.isEmpty() ? acid : name)
            + (slot == AutoEnrolPlugin.SLOT_PREWARM
                ? "：还有不到 1 小时开抢，趁现在打开 App 切到该账号点「刷新登录」"
                : "：请打开 App 切到该账号点「刷新登录」，还来得及手动报名");
        notifyRaw(ctx, key, acid, title, text);
    }

    /* ---------------- 开抢那一刻：提交报名 ---------------- */

    /**
     * 读任务 → 密集重试 → 没结果就链式再来一轮。
     * 只有成功、名额满/明确失败、或窗口结束才写终态结果并通知。
     */
    private void run(Context ctx, String key, String acid) {
        SharedPreferences sp = AutoEnrolPlugin.prefs(ctx);
        String raw = sp.getString(key, null);
        if (raw == null) return; // 已被取消

        String uid;
        String cookie;
        String name;
        String account;
        long at;
        int attempts;
        int bursts;
        try {
            JSONObject job = new JSONObject(raw);
            uid = job.optString("uid");
            cookie = job.optString("cookie");
            name = job.optString("name");
            account = job.optString("account");
            at = job.optLong("at", 0);
            attempts = job.optInt("attempts", 0);
            bursts = job.optInt("bursts", 0);
        } catch (Exception e) {
            sp.edit().remove(key).apply();
            return;
        }
        if (uid.isEmpty() || cookie.isEmpty()) {
            sp.edit().remove(key).apply();
            return;
        }

        long now = System.currentTimeMillis();
        long windowEnd = at + WINDOW_MS;

        // 前台可能已经报上了：成功结果很新就不用再打
        String resKey = resultKeyOf(uid, acid);
        String prev = sp.getString(resKey, null);
        boolean skip = false;
        if (prev != null) {
            try {
                JSONObject p = new JSONObject(prev);
                long pat = p.optLong("at", 0);
                if (p.optBoolean("ok", false) && pat > now - 30 * 60 * 1000L) skip = true;
                // 已经判定终结失败（名额满/参数错）也别再来一遍
                if ("fatal".equals(p.optString("kind")) && pat > at) skip = true;
            } catch (Exception ignored) {
                // 脏数据当作没结果
            }
        }
        if (skip) {
            sp.edit().remove(key).apply();
            return;
        }

        // 闹钟来晚了（ROM 延迟），窗口已过就只记一次迟到，不打扰用户
        if (now > windowEnd + 30_000L) {
            sp.edit().remove(key).apply();
            return;
        }

        long burstEnd = Math.min(now + BURST_MS, windowEnd);
        String lastMsg = null;
        String who = account == null || account.isEmpty() ? "" : "（" + account + "）";
        String label = who + (name == null || name.isEmpty() ? acid : name);

        while (true) {
            long t = System.currentTimeMillis();
            if (t > burstEnd) break;

            // 每轮重读任务：前台刷新登录后会 updateCookie，别一直用旧会话打
            String cur = sp.getString(key, null);
            if (cur == null) return; // 被取消了（用户关掉开关、或前台已成功）
            try {
                JSONObject job = new JSONObject(cur);
                uid = job.optString("uid", uid);
                cookie = job.optString("cookie", cookie);
            } catch (Exception ignored) {
                // 用上一轮的凭据继续
            }

            Outcome o = attempt(uid, acid, cookie);
            attempts++;

            if (o.ok) {
                publish(sp, key, uid, acid, true, o.msg, attempts, "enrol", true);
                notifyRaw(ctx, key, acid, "自动报名成功", label + "：" + o.msg);
                return;
            }
            if (o.fatal) {
                publish(sp, key, uid, acid, false, o.msg, attempts, "fatal", true);
                notifyRaw(ctx, key, acid, "自动报名未完成", label + "：" + o.msg);
                return;
            }

            // 可重试：只更新次数和"正在重试"的中间结果，不通知、不终结
            lastMsg = o.msg;
            saveJob(sp, key, attempts, bursts);
            publish(sp, key, uid, acid, false, o.msg + "，正在重试…", attempts, "retry", false);

            long gap = (System.currentTimeMillis() - at) < FAST_PHASE_MS ? FAST_GAP_MS : SLOW_GAP_MS;
            try {
                Thread.sleep(gap);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                return;
            }
        }

        long after = System.currentTimeMillis();
        if (after < windowEnd) {
            // 这一轮没结果但窗口还在：隔 1 秒再唤醒一轮，继续往下打
            saveJob(sp, key, attempts, bursts + 1);
            AutoEnrolPlugin.alarmAt(ctx, key, AutoEnrolPlugin.SLOT_FIRST, after + CHAIN_DELAY_MS);
            return;
        }

        // 窗口用完了还没报上
        String msg = lastMsg == null ? "报名窗口已结束，仍未成功" : lastMsg;
        publish(sp, key, uid, acid, false, msg, attempts, "fatal", true);
        notifyRaw(ctx, key, acid, "自动报名未完成", label + "：" + msg);
    }

    /** 结果键：新任务带 uid，旧任务（uid 为空）沿用旧键 */
    private static String resultKeyOf(String uid, String acid) {
        return uid == null || uid.isEmpty()
            ? AutoEnrolPlugin.RESULT_PREFIX + acid
            : AutoEnrolPlugin.resultKey(uid, acid);
    }

    /** 一次提交的结果分类 */
    private static final class Outcome {
        boolean ok;
        boolean fatal;
        String msg = "";
    }

    /**
     * 发一次报名请求并判断结果属于哪一类。
     *
     * 关键点：把「服务器繁忙」「系统异常」「请求超时」这些都算可重试，
     * 只有名额满、报名结束、参数错、登录失效才算终结——否则开抢时
     * 服务器一卡，程序就直接放弃，用户看到的就是"闪一下然后没了"。
     */
    private Outcome attempt(String uid, String acid, String cookie) {
        Outcome o = new Outcome();
        String body;
        try {
            String form = "userno=" + enc(uid) + "&relativeID=" + enc(acid);
            body = post(HOST + "/wxController/forEnrolAc", form, cookie, CONNECT_TIMEOUT, READ_TIMEOUT);
        } catch (Exception e) {
            o.msg = "网络异常";
            return o;
        }

        if (body == null) {
            o.msg = "服务器无响应";
            return o;
        }

        String t = body.trim();
        if (t.startsWith("<")) {
            // 返回 HTML 基本就是登录页：会话已失效，重试也没用
            o.fatal = true;
            o.msg = "登录已过期，需手动报名";
            return o;
        }

        try {
            JSONObject json = new JSONObject(t);
            int code = json.optInt("code", -1);
            String m = json.optString("msg", "");
            if (code == 200) {
                o.ok = true;
                String data = json.optString("data", "");
                o.msg = data.isEmpty() ? "报名成功" : data;
                return o;
            }
            o.msg = m.isEmpty() ? ("报名失败 (" + code + ")") : m;
            if (hasAny(m, DONE_WORDS)) {
                o.ok = true;
                return o;
            }
            if (hasAny(m, FATAL_WORDS) || code == 400 || code == 403 || code == 404) {
                o.fatal = true;
                return o;
            }
            // 5xx / 408 / 429 / 文案里带"繁忙"的，都留在可重试
            return o;
        } catch (Exception e) {
            // 返回了非 JSON 又不像登录页：当作临时故障继续试
            o.msg = "响应异常";
            return o;
        }
    }

    private static boolean hasAny(String s, String[] words) {
        if (s == null || s.isEmpty()) return false;
        for (String w : words) {
            if (s.contains(w)) return true;
        }
        return false;
    }

    /** 只更新任务里的计数，不动其它字段 */
    private static void saveJob(SharedPreferences sp, String key, int attempts, int bursts) {
        String raw = sp.getString(key, null);
        if (raw == null) return;
        try {
            JSONObject job = new JSONObject(raw);
            job.put("attempts", attempts);
            job.put("bursts", bursts);
            sp.edit().putString(key, job.toString()).apply();
        } catch (Exception ignored) {
            // 脏数据不影响继续重试
        }
    }

    /**
     * 写终态/中间结果。
     * @param finish true 表示这次开抢到此为止，顺手清掉任务，后续链式闹钟不会再排
     */
    private static void publish(SharedPreferences sp, String key, String uid, String acid,
                                boolean ok, String msg, int attempts, String kind, boolean finish) {
        try {
            String resKey = resultKeyOf(uid, acid);
            // 前台可能刚报成功并写了结果，别用"正在重试"把它盖回去
            if (!finish && !ok) {
                String prev = sp.getString(resKey, null);
                if (prev != null) {
                    JSONObject p = new JSONObject(prev);
                    if (p.optBoolean("ok", false)
                        && p.optLong("at", 0) > System.currentTimeMillis() - 10 * 60 * 1000L) {
                        return;
                    }
                }
            }

            JSONObject res = new JSONObject();
            res.put("acid", acid);
            res.put("uid", uid == null ? "" : uid);
            res.put("at", System.currentTimeMillis());
            res.put("ok", ok);
            res.put("msg", msg);
            res.put("attempts", attempts);
            res.put("kind", kind);
            SharedPreferences.Editor ed = sp.edit().putString(resKey, res.toString());
            if (finish) ed.remove(key);
            ed.apply();
        } catch (Exception ignored) {
            // 写不进去也不影响通知
        }
    }

    private void notifyRaw(Context ctx, String key, String acid, String title, String text) {
        try {
            NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                NotificationChannel ch = new NotificationChannel(
                    CHANNEL, "自动报名", NotificationManager.IMPORTANCE_HIGH
                );
                ch.setDescription("开抢自动报名的结果通知");
                nm.createNotificationChannel(ch);
            }

            Intent open = new Intent(ctx, MainActivity.class);
            open.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            open.putExtra("acid", acid);
            int piFlags = PendingIntent.FLAG_UPDATE_CURRENT;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) piFlags |= PendingIntent.FLAG_IMMUTABLE;
            PendingIntent pi = PendingIntent.getActivity(ctx, key.hashCode(), open, piFlags);

            NotificationCompat.Builder b = new NotificationCompat.Builder(ctx, CHANNEL)
                .setSmallIcon(android.R.drawable.stat_notify_sync)
                .setContentTitle(title)
                .setContentText(text)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(text))
                .setAutoCancel(true)
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setContentIntent(pi);

            // 两个账号同时报同一个活动时，通知不能互相覆盖
            nm.notify(key.hashCode(), b.build());
        } catch (Exception e) {
            Log.w(TAG, "notify failed", e);
        }
    }

    /** 把所有还没到点的任务重新排上。开机、覆盖安装、心跳自检都走这里 */
    static void rescheduleAll(Context ctx) {
        SharedPreferences sp = AutoEnrolPlugin.prefs(ctx);
        long now = System.currentTimeMillis();
        for (Map.Entry<String, ?> e : sp.getAll().entrySet()) {
            if (!e.getKey().startsWith(AutoEnrolPlugin.JOB_PREFIX)) continue;
            try {
                JSONObject job = new JSONObject(String.valueOf(e.getValue()));
                String acid = job.optString("acid");
                long at = job.optLong("at", 0);
                long warmAt = job.optLong("warmAt", 0);
                long prewarmAt = job.optLong("prewarmAt", 0);
                if (acid.isEmpty()) continue;
                if (at + 60_000 < now) continue; // 已经彻底错过，不再重排
                // 用存储键重排：新键是 uid@acid，旧键就是 acid，两者都能原样还原
                AutoEnrolPlugin.reschedule(ctx, e.getKey(), at, warmAt, prewarmAt);
            } catch (Exception ignored) {
                // 单条坏了不影响其它任务
            }
        }
    }

    /* ---------------- HTTP ---------------- */

    private static String enc(String s) {
        try {
            return URLEncoder.encode(s == null ? "" : s, "UTF-8");
        } catch (Exception e) {
            return "";
        }
    }

    private static String post(String url, String form, String cookie) {
        return post(url, form, cookie, 15000, 25000);
    }

    private static String post(String url, String form, String cookie, int connectMs, int readMs) {
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL(url).openConnection();
            c.setRequestMethod("POST");
            c.setDoOutput(true);
            c.setConnectTimeout(connectMs);
            c.setReadTimeout(readMs);
            c.setRequestProperty("Content-Type", "application/x-www-form-urlencoded;charset=UTF-8");
            c.setRequestProperty("User-Agent", UA);
            c.setRequestProperty("Accept", "*/*");
            c.setRequestProperty("Referer", HOST + "/yb/");
            c.setRequestProperty("Origin", HOST);
            if (cookie != null && !cookie.isEmpty()) c.setRequestProperty("Cookie", cookie);

            try (OutputStream os = c.getOutputStream()) {
                os.write(form.getBytes(StandardCharsets.UTF_8));
            }

            int code = c.getResponseCode();
            InputStream in = code >= 400 ? c.getErrorStream() : c.getInputStream();
            if (in == null) return null;

            StringBuilder sb = new StringBuilder();
            try (BufferedReader br = new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8))) {
                String line;
                while ((line = br.readLine()) != null) sb.append(line);
            }
            return sb.toString();
        } catch (Exception e) {
            Log.w(TAG, "post failed", e);
            return null;
        } finally {
            if (c != null) c.disconnect();
        }
    }
}
