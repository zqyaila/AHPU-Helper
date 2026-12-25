package cn.ahpu.erke;

import android.util.Base64;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

/**
 * 请假附件的图片直传（腾讯 COS 的 POST Object 表单上传）。
 *
 * 为什么非得放原生：COS 上传是 multipart/form-data，而 CapacitorHttp 的 body
 * 只接受字符串，做不出二进制分段；WebView 里用 FormData 直传又会被 CORS 拦。
 *
 * 只传图片：学校端的附件就是照片（诊断证明、请假条拍照），
 * 通用文件选择器在这里没有意义，反而更容易传错东西上去。
 */
@CapacitorPlugin(name = "ObsUpload")
public class ObsUploadPlugin extends Plugin {

    private static final String UA =
        "Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36";

    /**
     * @param url      COS 的 host（getUploadPolicy 返回的 host）
     * @param fields   getUploadPolicy 返回的 formData（key/policy/q-ak/... 原样带）
     * @param fileName 文件名（仅用于 Content-Disposition，不影响存储路径）
     * @param mime     图片类型，如 image/jpeg
     * @param base64   图片字节的 Base64（不要带 data:image/... 前缀）
     */
    @PluginMethod
    public void post(PluginCall call) {
        String url = call.getString("url");
        String base64 = call.getString("base64");
        String fileName = call.getString("fileName", "image.jpg");
        String mime = call.getString("mime", "image/jpeg");
        Object rawFields = call.getData().opt("fields");

        if (url == null || url.isEmpty() || base64 == null || base64.isEmpty()) {
            call.reject("缺少参数：url / base64");
            return;
        }
        if (!(rawFields instanceof JSONObject)) {
            call.reject("缺少参数：fields");
            return;
        }
        final JSONObject fields = (JSONObject) rawFields;

        // 网络请求不能在主线程
        getBridge().execute(() -> {
            try {
                byte[] data = Base64.decode(base64, Base64.DEFAULT);
                String boundary = "----erke" + System.currentTimeMillis();

                HttpURLConnection conn = (HttpURLConnection) new URL(url).openConnection();
                conn.setRequestMethod("POST");
                conn.setDoOutput(true);
                conn.setConnectTimeout(20_000);
                conn.setReadTimeout(90_000);
                conn.setRequestProperty("Content-Type", "multipart/form-data; boundary=" + boundary);
                conn.setRequestProperty("User-Agent", UA);
                conn.setRequestProperty("Accept", "*/*");

                OutputStream os = conn.getOutputStream();
                try {
                    // 顺序有讲究：key/policy 等表单字段必须在 file 之前
                    java.util.Iterator<String> keys = fields.keys();
                    while (keys.hasNext()) {
                        String k = keys.next();
                        String v = fields.optString(k, "");
                        writeField(os, boundary, k, v);
                    }
                    writeFile(os, boundary, "file", fileName, mime, data);
                    os.write(("--" + boundary + "--\r\n").getBytes(StandardCharsets.UTF_8));
                    os.flush();
                } finally {
                    try {
                        os.close();
                    } catch (IOException ignored) {
                        // 关不掉也无所谓，下面读响应
                    }
                }

                int code = conn.getResponseCode();
                InputStream is = code >= 400 ? conn.getErrorStream() : conn.getInputStream();
                String body = readAll(is);

                JSObject ret = new JSObject();
                ret.put("status", code);
                ret.put("body", body == null ? "" : body);
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("上传失败：" + (e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage()));
            }
        });
    }

    private static void writeField(OutputStream os, String boundary, String name, String value) throws IOException {
        String head = "--" + boundary + "\r\n"
            + "Content-Disposition: form-data; name=\"" + name + "\"\r\n\r\n"
            + value + "\r\n";
        os.write(head.getBytes(StandardCharsets.UTF_8));
    }

    private static void writeFile(OutputStream os, String boundary, String name, String fileName, String mime, byte[] data)
        throws IOException {
        String head = "--" + boundary + "\r\n"
            + "Content-Disposition: form-data; name=\"" + name + "\"; filename=\"" + fileName + "\"\r\n"
            + "Content-Type: " + mime + "\r\n\r\n";
        os.write(head.getBytes(StandardCharsets.UTF_8));
        os.write(data);
        os.write("\r\n".getBytes(StandardCharsets.UTF_8));
    }

    private static String readAll(InputStream is) throws IOException {
        if (is == null) return "";
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        byte[] buf = new byte[4096];
        int n;
        while ((n = is.read(buf)) > 0) bos.write(buf, 0, n);
        is.close();
        // COS 成功时返回空或 XML，统一按 UTF-8 转成字符串给 JS 判断
        return bos.toString("UTF-8");
    }
}
