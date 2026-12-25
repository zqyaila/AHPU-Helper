package cn.ahpu.erke;

import android.app.Activity;
import android.content.Intent;
import android.graphics.Bitmap;
import android.util.Base64;

import androidx.activity.result.ActivityResult;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.zxing.BarcodeFormat;
import com.google.zxing.EncodeHintType;
import com.google.zxing.client.android.Intents;
import com.google.zxing.common.BitMatrix;
import com.google.zxing.qrcode.QRCodeWriter;
import com.google.zxing.qrcode.decoder.ErrorCorrectionLevel;

import java.io.ByteArrayOutputStream;
import java.util.EnumMap;
import java.util.Map;

/**
 * 扫码入口。相册识别已经合并进 QrScanActivity 界面内，这里只负责起界面并回传结果。
 * encode 用于把之前扫到的 content 重新画成二维码（详情页「签到码」）。
 */
@CapacitorPlugin(name = "QrScan")
public class QrScanPlugin extends Plugin {

    @PluginMethod
    public void scan(PluginCall call) {
        Intent intent = new Intent(getContext(), QrScanActivity.class);
        startActivityForResult(call, intent, "scanResult");
    }

    /**
     * 生成二维码 PNG（base64 data URL）。前端不用引第三方 QR 库——
     * zxing core 本来就是扫码依赖，直接拿来编码。
     */
    @PluginMethod
    public void encode(PluginCall call) {
        String text = call.getString("text");
        if (text == null || text.isEmpty()) {
            call.reject("内容为空");
            return;
        }
        int size = call.getInt("size", 640);

        try {
            Map<EncodeHintType, Object> hints = new EnumMap<>(EncodeHintType.class);
            hints.put(EncodeHintType.CHARACTER_SET, "UTF-8");
            hints.put(EncodeHintType.ERROR_CORRECTION, ErrorCorrectionLevel.M);
            // 静区（quiet zone）留 2 个模块，再加上 View 的白色内边距才够 4 个模块；
            // 只留 1 个模块时定位块几乎贴边，真机上很容易扫不出
            hints.put(EncodeHintType.MARGIN, 2);

            BitMatrix m = new QRCodeWriter().encode(text, BarcodeFormat.QR_CODE, size, size, hints);
            int w = m.getWidth();
            int h = m.getHeight();
            int[] px = new int[w * h];
            for (int y = 0; y < h; y++) {
                int off = y * w;
                for (int x = 0; x < w; x++) {
                    px[off + x] = m.get(x, y) ? 0xFF000000 : 0xFFFFFFFF;
                }
            }

            Bitmap bmp = Bitmap.createBitmap(px, w, h, Bitmap.Config.ARGB_8888);
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            bmp.compress(Bitmap.CompressFormat.PNG, 100, out);
            bmp.recycle();

            JSObject ret = new JSObject();
            ret.put("dataUrl", "data:image/png;base64,"
                + Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP));
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("生成二维码失败");
        }
    }

    @ActivityCallback
    private void scanResult(PluginCall call, ActivityResult result) {
        if (call == null) return;

        if (result.getResultCode() != Activity.RESULT_OK) {
            call.reject("cancelled");
            return;
        }
        Intent data = result.getData();
        String text = data == null ? null : data.getStringExtra(Intents.Scan.RESULT);
        if (text == null || text.isEmpty()) {
            call.reject("没有识别到二维码");
            return;
        }
        JSObject ret = new JSObject();
        ret.put("text", text);
        call.resolve(ret);
    }
}
