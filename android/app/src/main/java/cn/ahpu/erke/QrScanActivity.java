package cn.ahpu.erke;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Matrix;
import android.net.Uri;
import android.os.Bundle;
import android.view.MotionEvent;
import android.view.View;
import android.widget.SeekBar;
import android.widget.TextView;
import android.widget.Toast;

import androidx.annotation.NonNull;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;

import com.google.zxing.BarcodeFormat;
import com.google.zxing.Binarizer;
import com.google.zxing.BinaryBitmap;
import com.google.zxing.DecodeHintType;
import com.google.zxing.LuminanceSource;
import com.google.zxing.MultiFormatReader;
import com.google.zxing.RGBLuminanceSource;
import com.google.zxing.ResultPoint;
import com.google.zxing.client.android.Intents;
import com.google.zxing.common.GlobalHistogramBinarizer;
import com.google.zxing.common.HybridBinarizer;
import com.journeyapps.barcodescanner.BarcodeCallback;
import com.journeyapps.barcodescanner.BarcodeResult;
import com.journeyapps.barcodescanner.CameraPreview;
import com.journeyapps.barcodescanner.camera.CameraSettings;

import java.io.IOException;
import java.io.InputStream;
import java.util.Collections;
import java.util.EnumMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * 自定义扫码界面：蓝色扫描线动画 + 相册入口都在这一个页面里。
 *
 * 没有用 zxing 的 CaptureActivity，因为它的取景框和按钮布局都写死在库资源里，
 * 无法改成"扫描线动效 + 内嵌相册按钮"。
 */
public class QrScanActivity extends Activity {

    private static final int REQ_PERM = 1001;
    private static final int REQ_ALBUM = 1002;

    private ScanBarcodeView barcodeView;
    private ScanOverlay overlay;
    private View exposureRow;
    private SeekBar seekExposure;
    private TextView tvExposure;
    private TextView btnExpMinus;
    private TextView btnExpPlus;
    private boolean handled = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_qr_scan);

        barcodeView = findViewById(R.id.barcode_view);
        overlay = findViewById(R.id.overlay);

        // 解码换成 RobustQrDecoder：它自带「只认二维码 + TRY_HARDER」，
        // 并且逐层放大取样区域、反色、换二值化、降采样，专门对付横放/倒放/斜着拿的码。
        // 库默认的 DefaultDecoderFactory 只解一帧中心区域，歪一点就放弃。
        barcodeView.setDecoderFactory(baseHints -> new RobustQrDecoder());

        // 连续对焦是近距离扫码的关键：默认的自动对焦在部分 ROM 上只在切后台后对一次，
        // 对着屏幕或纸面时一直停在远景，表现就是"怎么扫都扫不出"。
        CameraSettings cs = barcodeView.getCameraSettings();
        if (cs != null) {
            cs.setContinuousFocusEnabled(true);
            cs.setMeteringEnabled(true);
            // 部分机型开了这个会提升对比度，扫码更稳
            cs.setBarcodeSceneModeEnabled(true);
            barcodeView.setCameraSettings(cs);
        }

        // decodeSingle 只是登记回调并尝试启动解码线程，真正的启动发生在预览就绪的
        // previewStarted() 里。所以必须在这里无条件调用一次：若只在权限回调里调用，
        // 权限已授予时 decodeMode 会一直是 NONE，画面正常但永远不解码。
        startDecode();

        setupTouchFocus();
        setupExposure();
        // 每次打开都回到「自动」曝光，避免上次压反光留下的暗画面被误当成相机故障
        ScanCamera.reset();

        // 曝光范围只能等相机打开后再读：相机没开时库会直接跳过参数回调，
        // 提前问会永远等不到结果。预览可能因切后台/回来而重启，每次都要重新套一遍。
        barcodeView.addStateListener(new CameraPreview.StateListener() {
            @Override
            public void previewSized() {}

            @Override
            public void previewStarted() {
                runOnUiThread(() -> ScanCamera.attach(
                    barcodeView,
                    ScanCamera.current(),
                    QrScanActivity.this::onExposureRange
                ));
            }

            @Override
            public void previewStopped() {}

            @Override
            public void cameraError(Exception e) {}

            @Override
            public void cameraClosed() {}
        });

        findViewById(R.id.btn_close).setOnClickListener(v -> {
            setResult(RESULT_CANCELED);
            finish();
        });
        findViewById(R.id.btn_album).setOnClickListener(v -> pickImage());

        if (!hasCameraPermission()) {
            ActivityCompat.requestPermissions(this, new String[] { Manifest.permission.CAMERA }, REQ_PERM);
        }
    }

    private boolean hasCameraPermission() {
        return ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA)
            == PackageManager.PERMISSION_GRANTED;
    }

    private void startDecode() {
        barcodeView.decodeSingle(
            new BarcodeCallback() {
                @Override
                public void barcodeResult(BarcodeResult result) {
                    if (result == null || result.getText() == null) return;
                    finishWith(result.getText());
                }

                @Override
                public void possibleResultPoints(List<ResultPoint> points) {}
            }
        );
    }

    /* ---------------- 轻点对焦 / 曝光 ---------------- */

    /**
     * 轻点预览任意位置对焦到那里。
     *
     * 取景框只决定「解码哪一块」，不影响对焦——所以点框外也应该能对焦，
     * 近距离扫屏幕上的码时，用户往往是先点一下让它对上焦，再把码挪进框里。
     */
    private void setupTouchFocus() {
        barcodeView.setOnTouchListener((v, e) -> {
            if (e.getAction() == MotionEvent.ACTION_UP) {
                overlay.showFocus(e.getX(), e.getY());
                ScanCamera.focusAt(barcodeView, e.getX(), e.getY());
            }
            // 消费掉，避免事件继续往下传（SurfaceView 本身也不处理触摸）
            return true;
        });
    }

    private void setupExposure() {
        exposureRow = findViewById(R.id.exposure_row);
        seekExposure = findViewById(R.id.seek_exposure);
        tvExposure = findViewById(R.id.tv_exposure);
        btnExpMinus = findViewById(R.id.btn_exp_minus);
        btnExpPlus = findViewById(R.id.btn_exp_plus);

        seekExposure.setOnSeekBarChangeListener(new SeekBar.OnSeekBarChangeListener() {
            @Override
            public void onProgressChanged(SeekBar bar, int progress, boolean fromUser) {
                // 只认用户拖动：程序里 setProgress 同步界面时不要再下发一次
                if (!fromUser) return;
                applyExposure(ScanCamera.min() + progress);
            }

            @Override
            public void onStartTrackingTouch(SeekBar bar) {}

            @Override
            public void onStopTrackingTouch(SeekBar bar) {}
        });

        btnExpMinus.setOnClickListener(v -> applyExposure(ScanCamera.current() - 1));
        btnExpPlus.setOnClickListener(v -> applyExposure(ScanCamera.current() + 1));
    }

    /** 读相机支持范围成功后才显示这一行；不支持曝光补偿的机型直接藏掉 */
    private void onExposureRange(int min, int max, float step, int current) {
        if (isFinishing() || isDestroyed()) return;
        if (max <= min) {
            exposureRow.setVisibility(View.GONE);
            return;
        }
        exposureRow.setVisibility(View.VISIBLE);
        seekExposure.setMax(max - min);
        syncExposureUi(current);
    }

    private void applyExposure(int idx) {
        ScanCamera.setExposure(barcodeView, idx);
        syncExposureUi(ScanCamera.current());
    }

    private void syncExposureUi(int idx) {
        int min = ScanCamera.min();
        int max = ScanCamera.max();
        seekExposure.setProgress(idx - min);

        // 0 档就是「相机自动测光」，写成「自动」比 0.0 好懂
        if (idx == 0) {
            tvExposure.setText("自动");
        } else {
            tvExposure.setText(String.format(Locale.US, "%+.1f", idx * ScanCamera.step()));
        }

        // 到头了把对应按钮压暗，免得用户以为点了没反应
        btnExpMinus.setAlpha(idx > min ? 1f : 0.3f);
        btnExpPlus.setAlpha(idx < max ? 1f : 0.3f);
    }

    private void finishWith(String text) {
        if (handled) return;
        handled = true;
        Intent data = new Intent();
        data.putExtra(Intents.Scan.RESULT, text);
        setResult(RESULT_OK, data);
        finish();
    }

    @Override
    public void onRequestPermissionsResult(int code, @NonNull String[] perms, @NonNull int[] grant) {
        super.onRequestPermissionsResult(code, perms, grant);
        if (code != REQ_PERM) return;

        if (grant.length > 0 && grant[0] == PackageManager.PERMISSION_GRANTED) {
            // 相机就绪后 previewStarted() 会用 onCreate 里登记的 callback 拉起解码线程
            if (barcodeView != null) barcodeView.resume();
        } else {
            Toast.makeText(this, "需要相机权限才能扫码", Toast.LENGTH_SHORT).show();
            setResult(RESULT_CANCELED);
            finish();
        }
    }

    /* ---------------- 相册 ---------------- */

    private void pickImage() {
        Intent i = new Intent(Intent.ACTION_GET_CONTENT);
        i.setType("image/*");
        i.addCategory(Intent.CATEGORY_OPENABLE);
        startActivityForResult(i, REQ_ALBUM);
    }

    @Override
    protected void onActivityResult(int req, int res, Intent data) {
        super.onActivityResult(req, res, data);
        if (req != REQ_ALBUM) return;
        if (res != RESULT_OK || data == null || data.getData() == null) return;

        handlePickedImage(data.getData());
    }

    /**
     * 相册图解码放后台线程：2800 长边 + 多次尝试要一两秒，
     * 在主线程做会直接卡住界面，看起来像点不动。
     */
    private void handlePickedImage(final Uri uri) {
        Toast.makeText(this, "正在识别图片…", Toast.LENGTH_SHORT).show();
        new Thread(() -> {
            final String text = decodeFromUri(uri);
            runOnUiThread(() -> {
                if (isFinishing() || isDestroyed()) return;
                if (text == null || text.isEmpty()) {
                    Toast.makeText(this, "图片里没有识别到二维码，换个角度或裁掉多余背景再试", Toast.LENGTH_LONG).show();
                } else {
                    finishWith(text);
                }
            });
        }, "qr-image-decode").start();
    }

    /**
     * 一张图不一定一次就能解出来，按成本从低到高逐级尝试：
     *   1600 四方向 → 1600 缩一半 → 2800 四方向 → 2800 缩一半
     * 为什么需要多级：截屏里的码对浅色主题是白底黑码，深色主题就成了黑底白码；
     * 整张照片里码只占一小块时，降采样到 1600 会让模块糊成一片；
     * 而相册里的照片方向由 EXIF 决定，方向没摆对时 zxing 认不出——
     * 所以每个尺寸都转 0/90/180/270 各试一遍。
     */
    private String decodeFromUri(Uri uri) {
        final int[] sides = { 1600, 2800 };
        for (int side : sides) {
            Bitmap bmp = null;
            try {
                bmp = loadScaledBitmap(uri, side);
            } catch (Exception | OutOfMemoryError e) {
                // 超大图降采样也可能 OOM，跳过这一级继续试
                continue;
            }
            if (bmp == null) continue;

            try {
                String t = scanAllRotations(bmp);
                if (t == null || t.isEmpty()) {
                    int hw = Math.max(1, bmp.getWidth() / 2);
                    int hh = Math.max(1, bmp.getHeight() / 2);
                    Bitmap half = Bitmap.createScaledBitmap(bmp, hw, hh, true);
                    try {
                        t = scanAllRotations(half);
                    } finally {
                        if (half != bmp) half.recycle();
                    }
                }
                if (t != null && !t.isEmpty()) return t;
            } finally {
                bmp.recycle();
            }
        }
        return null;
    }

    /** 四个方向各扫一遍。0° 之外的方向解完立刻回收，峰值内存不会翻倍太多 */
    private String scanAllRotations(Bitmap bmp) {
        for (int deg : new int[] { 0, 90, 180, 270 }) {
            Bitmap b = deg == 0 ? bmp : rotate(bmp, deg);
            if (b == null) continue;
            try {
                String t = decodeVariants(b);
                if (t != null && !t.isEmpty()) return t;
            } finally {
                if (b != bmp) b.recycle();
            }
        }
        return null;
    }

    private Bitmap rotate(Bitmap src, int degrees) {
        try {
            Matrix m = new Matrix();
            m.postRotate(degrees);
            return Bitmap.createBitmap(src, 0, 0, src.getWidth(), src.getHeight(), m, false);
        } catch (Exception | OutOfMemoryError e) {
            return null;
        }
    }

    /**
     * 相册里常是 12MP 起步的原图，整张解成 int[] 要 48MB，低端机直接 OOM。
     * 二维码识别不需要那么大，按需降采样到长边 1600 内即可。
     */
    private Bitmap loadScaledBitmap(Uri uri, int maxSide) throws IOException {
        BitmapFactory.Options probe = new BitmapFactory.Options();
        probe.inJustDecodeBounds = true;
        try (InputStream in = getContentResolver().openInputStream(uri)) {
            BitmapFactory.decodeStream(in, null, probe);
        }
        if (probe.outWidth <= 0 || probe.outHeight <= 0) return null;

        int sample = 1;
        int longest = Math.max(probe.outWidth, probe.outHeight);
        while (longest / (sample * 2) >= maxSide) sample *= 2;

        BitmapFactory.Options opt = new BitmapFactory.Options();
        opt.inSampleSize = sample;
        // 二维码是黑白的，565 足够，内存直接省一半——2800 长边用 ARGB_8888 要 23MB
        opt.inPreferredConfig = Bitmap.Config.RGB_565;
        try (InputStream in = getContentResolver().openInputStream(uri)) {
            return BitmapFactory.decodeStream(in, null, opt);
        }
    }

    /**
     * 同一张图试四种组合：混合法 / 混合法反色 / 全局直方图 / 全局直方图反色。
     *
     * 混合法（默认）擅长安不平的光照；全局直方图在整体偏暗或对比度低时更稳，
     * 截图类图片常见这种。反色是为了深色主题截图、白码黑底。
     * 像素只取一遍——一次 getPixels 就是 w×h 个 int，每换一种组合重取一遍太浪费。
     */
    private String decodeVariants(Bitmap bmp) {
        int w = bmp.getWidth();
        int h = bmp.getHeight();
        if (w <= 0 || h <= 0) return null;

        int[] pixels;
        try {
            pixels = new int[w * h];
            bmp.getPixels(pixels, 0, w, 0, 0, w, h);
        } catch (Exception | OutOfMemoryError e) {
            return null;
        }

        LuminanceSource source = new RGBLuminanceSource(w, h, pixels);
        String t = decodeSource(source, false);
        if (t == null || t.isEmpty()) t = decodeSource(source, true);
        if (t == null || t.isEmpty()) t = decodeSource(source.invert(), false);
        if (t == null || t.isEmpty()) t = decodeSource(source.invert(), true);
        return t;
    }

    private String decodeSource(LuminanceSource source, boolean global) {
        Map<DecodeHintType, Object> hints = new EnumMap<>(DecodeHintType.class);
        hints.put(DecodeHintType.POSSIBLE_FORMATS, Collections.singletonList(BarcodeFormat.QR_CODE));
        hints.put(DecodeHintType.TRY_HARDER, Boolean.TRUE);
        hints.put(DecodeHintType.CHARACTER_SET, "UTF-8");

        try {
            Binarizer bin = global
                ? new GlobalHistogramBinarizer(source)
                : new HybridBinarizer(source);
            return new MultiFormatReader().decode(new BinaryBitmap(bin), hints).getText();
        } catch (Exception | OutOfMemoryError ignored) {
            // 认不出是常态，调用方会接着试下一种
            return null;
        }
    }

    /* ---------------- 生命周期 ---------------- */

    @Override
    protected void onResume() {
        super.onResume();
        // 权限没给时不要 resume，否则相机初始化失败会黑屏且没有任何提示
        if (barcodeView != null && hasCameraPermission()) {
            barcodeView.resume();
        }
    }

    @Override
    protected void onPause() {
        super.onPause();
        if (barcodeView != null) {
            barcodeView.pause();
        }
    }
}
