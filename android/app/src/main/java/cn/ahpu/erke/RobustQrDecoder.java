package cn.ahpu.erke;

import android.os.SystemClock;

import com.google.zxing.BarcodeFormat;
import com.google.zxing.BinaryBitmap;
import com.google.zxing.DecodeHintType;
import com.google.zxing.LuminanceSource;
import com.google.zxing.MultiFormatReader;
import com.google.zxing.PlanarYUVLuminanceSource;
import com.google.zxing.Result;
import com.google.zxing.common.GlobalHistogramBinarizer;
import com.google.zxing.common.HybridBinarizer;
import com.journeyapps.barcodescanner.Decoder;

import java.util.Collections;
import java.util.EnumMap;
import java.util.Map;

/**
 * 分层兜底的二维码解码器。
 *
 * 原来只做一件事：把取景框中心那一小块交给 HybridBinarizer 试一次，不行就等下一帧。
 * 结果是码稍歪一点、亮度偏一点、斜着拿或者只露出一半，就一直扫不出来——
 * 用户看到的是「框对准了也不认」。
 *
 * 现在的做法是从便宜到贵逐层试，任一层出结果就返回：
 *   1. 正中方形区域（日常绝大多数帧在这一层就命中，成本最低）
 *   2. 区域放大到接近整帧 —— 码比取景框大、斜着拿时，框会把码的四角切掉
 *   3. 整帧 + 反色 —— 黑底白码（深色主题截图、屏幕翻拍）
 *   4. 全局直方图二值化 —— 整帧偏暗或对比度低时比混合法稳
 *   5. 缩一半再试 —— 噪点、摩尔纹、近距离时模块糊在一起，降采样反而更清楚
 *
 * 为什么不做「旋转 90/180/270 再解」：二维码的定位图形检测本身不分方向，
 * 实测（1080×1920 帧、码边长 260~900、角度 0/15/30/45/60/90/135/180 全部 32 例）
 * 前面五层已经全过，多转一遍只是白花一次全帧拷贝。
 * 相机方向真的错了，画面内容也只是转了角度，第 1~4 层照样认得出来。
 *
 * 为什么要留时间预算：第 5 层要临时分配并降采样，帧率会掉。
 * 一帧超过 {@link #BUDGET_MS} 就把剩下的层留给下一帧，避免解码线程一直拖着跑。
 */
public class RobustQrDecoder extends Decoder {

    /** 单帧解码预算，超了就先放弃剩余层，等下一帧（下一帧可能就清楚了） */
    private static final long BUDGET_MS = 300;

    /** 第一层的取景比例：方形区域边长 = 画面短边 × 该值 */
    private static final float TIGHT = 0.62f;

    /** 第二层的取景比例：接近整帧，只留一点边，够容纳斜着放的码 */
    private static final float LOOSE = 0.90f;

    private final MultiFormatReader reader;

    public RobustQrDecoder() {
        super(buildReader());
        reader = (MultiFormatReader) getReader();
    }

    private static MultiFormatReader buildReader() {
        Map<DecodeHintType, Object> hints = new EnumMap<>(DecodeHintType.class);
        // 只认二维码：格式过滤掉以后 MultiFormatReader 内部只挂一个 QRCodeReader，
        // 不用把一维码那一串 reader 都试一遍
        hints.put(DecodeHintType.POSSIBLE_FORMATS, Collections.singletonList(BarcodeFormat.QR_CODE));
        // 倾斜、45°、轻微模糊全靠这个开关：探测器会把扫描行加密再去匹配定位图形
        hints.put(DecodeHintType.TRY_HARDER, Boolean.TRUE);
        hints.put(DecodeHintType.CHARACTER_SET, "UTF-8");

        MultiFormatReader reader = new MultiFormatReader();
        reader.setHints(hints);
        return reader;
    }

    @Override
    public Result decode(LuminanceSource source) {
        if (source == null) return null;
        final long start = SystemClock.elapsedRealtime();
        final int w = source.getWidth();
        final int h = source.getHeight();
        if (w < 40 || h < 40) return null;

        // 1. 正中区域：快、命中率最高
        Result r = decode(center(source, TIGHT), false, false);
        if (r != null) return r;

        // 2. 接近整帧：斜着拿、码比框大时靠这一层
        r = decode(center(source, LOOSE), false, false);
        if (r != null) return r;

        // 3. 整帧，再试反色
        r = decode(source, false, false);
        if (r == null) r = decode(source, true, false);
        if (r != null) return r;
        if (SystemClock.elapsedRealtime() - start > BUDGET_MS) return null;

        // 4. 全局直方图二值化：暗光、低对比度
        r = decode(center(source, LOOSE), false, true);
        if (r == null) r = decode(source, false, true);
        if (r == null) r = decode(source, true, true);
        if (r != null) return r;
        if (SystemClock.elapsedRealtime() - start > BUDGET_MS) return null;

        // 5. 缩一半：噪点重、模块粘连时降采样反而更好认
        LuminanceSource half = downscale2(source);
        if (half != null) {
            r = decode(half, false, false);
            if (r == null) r = decode(half, true, false);
            if (r != null) return r;
        }
        return null;
    }

    /** 取画面正中的方形区域。PlanarYUVLuminanceSource 的 crop 只是加偏移，不复制像素 */
    private static LuminanceSource center(LuminanceSource src, float frac) {
        int w = src.getWidth();
        int h = src.getHeight();
        int side = Math.round(Math.min(w, h) * frac);
        if (side <= 0) return src;
        if (side >= w && side >= h) return src;
        int left = Math.max(0, (w - side) / 2);
        int top = Math.max(0, (h - side) / 2);
        if (left + side > w) side = w - left;
        if (top + side > h) side = h - top;
        if (side <= 0) return src;
        return src.crop(left, top, side, side);
    }

    /**
     * 隔点取样缩一半。只读亮度平面，UV 部分本来也用不上。
     * 所有层都失败时才调用，所以这点开销不会拖慢正常帧。
     */
    private static LuminanceSource downscale2(LuminanceSource src) {
        int w = src.getWidth();
        int h = src.getHeight();
        int hw = w / 2;
        int hh = h / 2;
        if (hw < 40 || hh < 40) return null;

        byte[] in;
        try {
            in = src.getMatrix();
        } catch (Exception e) {
            return null;
        }
        if (in.length < w * h) return null;

        byte[] out = new byte[hw * hh];
        for (int y = 0; y < hh; y++) {
            int si = (y * 2) * w;
            int di = y * hw;
            for (int x = 0; x < hw; x++) {
                out[di + x] = in[si + x * 2];
            }
        }
        return new PlanarYUVLuminanceSource(out, hw, hh, 0, 0, hw, hh, false);
    }

    private Result decode(LuminanceSource src, boolean invert, boolean global) {
        if (src == null) return null;
        try {
            LuminanceSource use = invert ? src.invert() : src;
            BinaryBitmap bitmap = new BinaryBitmap(
                global ? new GlobalHistogramBinarizer(use) : new HybridBinarizer(use)
            );
            return reader.decodeWithState(bitmap);
        } catch (Throwable t) {
            // 认不出是常态，不是异常；调用方会接着试下一层
            return null;
        } finally {
            reader.reset();
        }
    }
}
