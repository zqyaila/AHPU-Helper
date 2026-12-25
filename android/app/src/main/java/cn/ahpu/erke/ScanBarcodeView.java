package cn.ahpu.erke;

import android.content.Context;
import android.graphics.Rect;
import android.util.AttributeSet;

import com.journeyapps.barcodescanner.BarcodeView;
import com.journeyapps.barcodescanner.Size;

/**
 * 解码区域从「取景框中心」放开到「整帧」，其余交给 {@link RobustQrDecoder} 分层筛。
 *
 * 曾经这里把解码区收窄到取景框的 75%（约整帧的 56% 面积），理由是省算力。
 * 代价是码一旦没落在正中间就永远解不出来：
 *   - 斜着拿手机，方形的码转 45° 后外接矩形要放大 √2，四角被裁掉；
 *   - 码比取景框大（离得近），框外那圈直接被丢掉，定位图形缺一个就识别不了；
 *   - 屏幕翻拍、纸面上有文字干扰时，用户很难把码摆到框正中。
 *
 * 现在把整帧都交给解码器，由它自己先试中心小块（成本依旧低），失败再逐层放大、
 * 反色、降采样——宁可多花几毫秒，也不要「框对准了却扫不出来」。
 */
public class ScanBarcodeView extends BarcodeView {

    public ScanBarcodeView(Context context, AttributeSet attrs) {
        super(context, attrs);
    }

    @Override
    public Rect getPreviewFramingRect() {
        Size size = getPreviewSize();
        if (size == null || size.width <= 0 || size.height <= 0) {
            // 预览尺寸还没协商出来时沿用库的算法，避免返回 null 导致解码线程不启动
            return super.getPreviewFramingRect();
        }
        return new Rect(0, 0, size.width, size.height);
    }
}
