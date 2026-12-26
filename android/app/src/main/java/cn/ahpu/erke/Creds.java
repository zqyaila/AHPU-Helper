package cn.ahpu.erke;

import android.content.Context;
import android.content.SharedPreferences;
import android.os.Build;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;

import org.json.JSONObject;

import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * 本机保存的学校认证（CAS）学工号与密码。
 *
 * 为什么要单独存在原生这边，而不是 localStorage：
 * 1. 密码不该出现在网页层——JS 一旦被注入或调试打开就能整串读走；原生只把
 *    「有哪些学工号」告诉网页，真正的密码只在原生内部用。
 * 2. 登录表单在系统 WebView 里，只有原生能注入 JS 去填。
 *
 * 存储位置是应用私有 SharedPreferences（/data/data/cn.ahpu.erke/...），
 * 其它应用读不到；卸载即消失。删除账号时由网页层调用 forgetUid 一并清掉。
 */
final class Creds {

    private static final String SP = "erke_creds";
    private static final String K_REMEMBER = "remember";
    private static final String K_LAST = "last_user";
    /** bad_<学工号> = 发现密码不对的时间：有值就不再自动提交，也不再预填密码 */
    private static final String P_BAD = "bad_";
    /** afail_<学工号> = 上一次自动登录失败的时间：短时间内不再自动提交，免得撞风控 */
    private static final String P_AUTO_FAIL = "afail_";
    /** 自动登录失败后的冷却：这段时间内只预填学号，不再自动提交 */
    private static final long AUTO_COOLDOWN_MS = 5 * 60_000L;
    /** Android Keystore 里的 AES 密钥别名（密码加密存储，不再明文落盘） */
    private static final String KEY_ALIAS = "erke_creds_aes_v1";
    private static final int V_ENC = 2;
    private static volatile boolean migrated = false;

    private Creds() {}

    /* ---------------- 密码加密（Android Keystore AES/GCM） ---------------- */

    private static SecretKey aesKey() throws Exception {
        KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
        ks.load(null);
        if (ks.containsAlias(KEY_ALIAS)) return (SecretKey) ks.getKey(KEY_ALIAS, null);
        KeyGenerator kg = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        kg.init(new KeyGenParameterSpec.Builder(KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build());
        return kg.generateKey();
    }

    /** 返回 "base64(iv):base64(密文)"；失败抛异常（调用方不会退化成明文保存） */
    private static String encryptPwd(String pwd) throws Exception {
        Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
        c.init(Cipher.ENCRYPT_MODE, aesKey());
        byte[] iv = c.getIV();
        byte[] ct = c.doFinal(pwd.getBytes(StandardCharsets.UTF_8));
        return Base64.encodeToString(iv, Base64.NO_WRAP) + ":" + Base64.encodeToString(ct, Base64.NO_WRAP);
    }

    private static String decryptPwd(String enc) throws Exception {
        int split = enc == null ? -1 : enc.indexOf(':');
        if (split <= 0 || split >= enc.length() - 1) throw new Exception("bad cipher");
        byte[] iv = Base64.decode(enc.substring(0, split), Base64.NO_WRAP);
        byte[] ct = Base64.decode(enc.substring(split + 1), Base64.NO_WRAP);
        Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
        c.init(Cipher.DECRYPT_MODE, aesKey(), new GCMParameterSpec(128, iv));
        return new String(c.doFinal(ct), StandardCharsets.UTF_8);
    }

    /**
     * 把旧版明文存的密码（JSON 里的 "p" 字段）就地迁移成 Keystore 加密的 "e"。
     * 每个进程只尝试一次；低版本没有 Keystore AES 时直接删掉明文密码，宁可让用户重输。
     */
    static void migrateLegacy(Context c) {
        if (migrated) return;
        migrated = true;
        try {
            SharedPreferences sp = sp(c);
            SharedPreferences.Editor ed = null;
            for (Map.Entry<String, ?> en : sp.getAll().entrySet()) {
                String key = en.getKey();
                if (!key.startsWith("u_") || !(en.getValue() instanceof String)) continue;
                try {
                    JSONObject o = new JSONObject((String) en.getValue());
                    String plain = o.optString("p", "");
                    if (plain.isEmpty()) continue;
                    if (ed == null) ed = sp.edit();
                    o.remove("p");
                    o.put("v", V_ENC);
                    if (Build.VERSION.SDK_INT >= 23) {
                        try { o.put("e", encryptPwd(plain)); } catch (Exception e) { o.remove("e"); }
                    }
                    ed.putString(key, o.toString());
                } catch (Exception ignored) {
                }
            }
            if (ed != null) ed.apply();
        } catch (Exception ignored) {
        }
    }

    static SharedPreferences sp(Context c) {
        return c.getSharedPreferences(SP, Context.MODE_PRIVATE);
    }

    /** 默认开启：用户要的就是「下次不用手打」 */
    static boolean remember(Context c) {
        return sp(c).getBoolean(K_REMEMBER, true);
    }

    static void setRemember(Context c, boolean on) {
        sp(c).edit().putBoolean(K_REMEMBER, on).apply();
    }

    /**
     * 记下「这个学工号的密码不对」。
     *
     * 自动提交最怕的就是拿着过期密码一遍遍去撞：CAS 有失败次数限制，
     * 撞几次会把账号锁住。所以只要认证中心明确回了「密码错误」，
     * 就不再自动提交，登录窗口也只预填学号、把密码留给用户重输。
     * 下次真正登录成功时由 {@link #clearBad} 清掉。
     */
    static void markBad(Context c, String user) {
        if (user == null || user.trim().isEmpty()) return;
        sp(c).edit().putLong(P_BAD + user.trim(), System.currentTimeMillis()).apply();
    }

    static boolean bad(Context c, String user) {
        if (user == null || user.trim().isEmpty()) return false;
        return sp(c).getLong(P_BAD + user.trim(), 0L) > 0;
    }

    static void clearBad(Context c, String user) {
        if (user == null || user.trim().isEmpty()) return;
        sp(c).edit().remove(P_BAD + user.trim()).apply();
    }

    /** 自动登录刚失败过（滑块、超时、被风控）：冷却期内别再自动提交 */
    static void markAutoFail(Context c, String user) {
        if (user == null || user.trim().isEmpty()) return;
        sp(c).edit().putLong(P_AUTO_FAIL + user.trim(), System.currentTimeMillis()).apply();
    }

    static boolean autoBlocked(Context c, String user) {
        if (user == null || user.trim().isEmpty()) return false;
        long at = sp(c).getLong(P_AUTO_FAIL + user.trim(), 0L);
        return at > 0 && System.currentTimeMillis() - at < AUTO_COOLDOWN_MS;
    }

    static void clearAutoFail(Context c, String user) {
        if (user == null || user.trim().isEmpty()) return;
        sp(c).edit().remove(P_AUTO_FAIL + user.trim()).apply();
    }

    static void save(Context c, String user, String pwd) {
        if (user == null || pwd == null) return;
        String u = user.trim();
        if (u.isEmpty() || pwd.isEmpty()) return;
        try {
            JSONObject o = new JSONObject();
            o.put("u", u);
            o.put("at", System.currentTimeMillis());
            o.put("v", V_ENC);
            if (Build.VERSION.SDK_INT >= 23) {
                // 只保存 Keystore 加密后的密文 "e"；加密失败就不存密码（绝不退回明文）
                o.put("e", encryptPwd(pwd));
            }
            sp(c).edit()
                .putString("u_" + u, o.toString())
                .putString(K_LAST, u)
                .apply();
        } catch (Exception ignored) {
            // 存不下只是下次要手输，不影响本次登录
        }
    }

    /** 登录成功后把 uid 和这次输入的学工号绑起来，下次按 uid 就能取到 */
    static void bind(Context c, String uid, String user) {
        if (uid == null || uid.isEmpty() || user == null || user.isEmpty()) return;
        sp(c).edit().putString("uid_" + uid, user.trim()).apply();
    }

    static String lastUser(Context c) {
        return sp(c).getString(K_LAST, "");
    }

    /** 取某个 uid 对应的学工号与密码，返回 {user, pwd} 或 null */
    static String[] forUid(Context c, String uid) {
        if (uid == null || uid.isEmpty()) return null;
        migrateLegacy(c);
        String user = sp(c).getString("uid_" + uid, "");
        return user.isEmpty() ? null : forUser(c, user);
    }

    static String[] forUser(Context c, String user) {
        if (user == null) return null;
        migrateLegacy(c);
        String u = user.trim();
        if (u.isEmpty()) return null;
        String raw = sp(c).getString("u_" + u, "");
        if (raw == null || raw.isEmpty()) return null;
        try {
            JSONObject o = new JSONObject(raw);
            String name = o.optString("u", u);
            String pwd;
            String enc = o.optString("e", "");
            if (!enc.isEmpty() || o.optInt("v", 0) >= V_ENC) {
                if (Build.VERSION.SDK_INT < 23 || enc.isEmpty()) return null;
                try {
                    pwd = decryptPwd(enc);
                } catch (Exception e) {
                    return null; // 密钥失效/密文损坏：让用户重新输入，不崩也不回退明文
                }
            } else {
                pwd = o.optString("p", "");
                if (!pwd.isEmpty() && Build.VERSION.SDK_INT >= 23) {
                    try {
                        o.remove("p");
                        o.put("e", encryptPwd(pwd));
                        o.put("v", V_ENC);
                        sp(c).edit().putString("u_" + u, o.toString()).apply();
                    } catch (Exception ignored) {
                    }
                }
            }
            if (name.isEmpty() || pwd.isEmpty()) return null;
            return new String[]{name, pwd};
        } catch (Exception e) {
            return null;
        }
    }

    static void forget(Context c, String user) {
        if (user == null) return;
        String u = user.trim();
        if (u.isEmpty()) return;
        SharedPreferences.Editor ed = sp(c).edit().remove("u_" + u);
        ed.remove(P_BAD + u);
        ed.remove(P_AUTO_FAIL + u);
        // 绑在它名下的 uid 也要断掉，否则界面还会显示「已保存密码」
        for (Map.Entry<String, ?> e : sp(c).getAll().entrySet()) {
            if (e.getKey().startsWith("uid_") && u.equals(e.getValue())) ed.remove(e.getKey());
        }
        ed.apply();
    }

    static void forgetUid(Context c, String uid) {
        if (uid == null || uid.isEmpty()) return;
        String user = sp(c).getString("uid_" + uid, "");
        if (!user.isEmpty()) forget(c, user);
        else sp(c).edit().remove("uid_" + uid).apply();
    }

    static void clearAll(Context c) {
        SharedPreferences.Editor ed = sp(c).edit();
        for (String k : sp(c).getAll().keySet()) {
            if (k.startsWith("u_") || k.startsWith("uid_") || k.startsWith(P_BAD) || k.startsWith(P_AUTO_FAIL)) {
                ed.remove(k);
            }
        }
        ed.apply();
    }

    static final class Entry {
        final String user;
        final String uid;
        final long at;

        Entry(String user, String uid, long at) {
            this.user = user;
            this.uid = uid;
            this.at = at;
        }
    }

    /** 列出已保存的学工号（不含密码），按最近一次使用排序 */
    static List<Entry> list(Context c) {
        migrateLegacy(c);
        List<Entry> out = new ArrayList<>();
        try {
            SharedPreferences sp = sp(c);
            Map<String, String> uidOfUser = new HashMap<>();
            for (Map.Entry<String, ?> e : sp.getAll().entrySet()) {
                if (e.getKey().startsWith("uid_") && e.getValue() instanceof String) {
                    uidOfUser.put((String) e.getValue(), e.getKey().substring(4));
                }
            }
            for (Map.Entry<String, ?> e : sp.getAll().entrySet()) {
                if (!e.getKey().startsWith("u_")) continue;
                if (!(e.getValue() instanceof String)) continue;
                try {
                    JSONObject o = new JSONObject((String) e.getValue());
                    String user = o.optString("u", "");
                    boolean hasSecret = !o.optString("e", "").isEmpty() || !o.optString("p", "").isEmpty();
                    if (user.isEmpty() || !hasSecret) continue;
                    String uid = uidOfUser.containsKey(user) ? uidOfUser.get(user) : "";
                    out.add(new Entry(user, uid == null ? "" : uid, o.optLong("at", 0)));
                } catch (Exception ignored) {
                    // 坏条目跳过
                }
            }
        } catch (Exception ignored) {
            // 读不出来就当没有
        }
        Collections.sort(out, new Comparator<Entry>() {
            @Override
            public int compare(Entry a, Entry b) {
                return Long.compare(b.at, a.at);
            }
        });
        return out;
    }
}
