package cn.ahpu.erke;

import android.animation.ValueAnimator;
import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.LinearGradient;
import android.graphics.Paint;
import android.graphics.PorterDuff;
import android.graphics.PorterDuffXfermode;
import android.graphics.RectF;
import android.graphics.Shader;
import android.util.AttributeSet;
import android.view.View;
import android.view.animation.LinearInterpolator;

/**
 * 扫码取景遮罩：半透明蒙层挖出方框 + 四角高亮 + 一条蓝色扫描线上下往复。
 * 全部自绘，避免依赖 zxing 自带的 ViewfinderView（样式不可控）。
 */
public class ScanOverlay extends View {

    private static final int BLUE = 0xFF2563EB;

    private final Paint maskPaint = new Paint();
    private final Paint clearPaint = new Paint();
    private final Paint cornerPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint linePaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint trailPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint focusPaint = new Paint(Paint.ANTI_ALIAS_FLAG);

    private final RectF frame = new RectF();
    private float progress = 0f;
    private ValueAnimator animator;

    /* 轻点对焦的提示圈：点下去那一刻在手指位置画一圈，收缩 + 淡出 */
    private float focusX = -1f;
    private float focusY = -1f;
    private float focusRadius = 0f;
    private int focusAlpha = 0;
    private ValueAnimator focusAnim;

    /**
     * 蒙层、挖洞、四角都是静态的，缓存成位图。
     * 原来每帧都在软件图层上重画全屏蒙层 + CLEAR 混合 + 阴影模糊，
     * 1080×2400 的 60fps 全屏合成很吃 CPU，会和解码线程抢资源、拖慢识别。
     */
    private Bitmap staticLayer;

    public ScanOverlay(Context context, AttributeSet attrs) {
        super(context, attrs);

        maskPaint.setColor(0xB3000000);

        clearPaint.setXfermode(new PorterDuffXfermode(PorterDuff.Mode.CLEAR));

        cornerPaint.setColor(BLUE);
        cornerPaint.setStyle(Paint.Style.STROKE);
        cornerPaint.setStrokeWidth(dp(3.5f));
        cornerPaint.setStrokeCap(Paint.Cap.ROUND);

        linePaint.setColor(BLUE);
        linePaint.setStrokeWidth(dp(2.5f));
        // setShadowLayer 在软件层每帧都要做一次模糊，很贵；改用渐变光带模拟发光

        focusPaint.setStyle(Paint.Style.STROKE);
        focusPaint.setStrokeWidth(dp(2f));
        focusPaint.setColor(0xFFFFFFFF);
    }

    /**
     * 轻点对焦时在点击处闪一个圈。
     * 相机那边给不了「对焦成功/失败」的可靠回调（厂商实现差异太大），
     * 所以这里只做「我收到了这次点击」的反馈，不假装表示对焦结果。
     */
    public void showFocus(float x, float y) {
        focusX = x;
        focusY = y;
        if (focusAnim != null) focusAnim.cancel();
        focusAnim = ValueAnimator.ofFloat(0f, 1f);
        focusAnim.setDuration(900);
        focusAnim.addUpdateListener(a -> {
            float t = (float) a.getAnimatedValue();
            // 前 30% 从大到小收到位，之后原地淡出
            float shrink = Math.min(1f, t / 0.3f);
            focusRadius = dp(46) - dp(12) * shrink;
            focusAlpha = t < 0.3f
                ? Math.round(255 * shrink)
                : Math.round(255 * (1f - (t - 0.3f) / 0.7f));
            invalidate();
        });
        focusAnim.start();
    }

    private float dp(float v) {
        return v * getResources().getDisplayMetrics().density;
    }

    @Override
    protected void onSizeChanged(int w, int h, int oldw, int oldh) {
        super.onSizeChanged(w, h, oldw, oldh);
        buildStaticLayer(w, h);
    }

    /** 把蒙层、挖洞、四角一次性画进位图，之后每帧只贴图 */
    private void buildStaticLayer(int w, int h) {
        if (w <= 0 || h <= 0) return;

        if (staticLayer != null && !staticLayer.isRecycled()) staticLayer.recycle();
        staticLayer = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888);
        Canvas c = new Canvas(staticLayer);

        float size = Math.min(w, h) * 0.68f;
        float left = (w - size) / 2f;
        float top = (h - size) / 2f;
        frame.set(left, top, left + size, top + size);

        c.drawRect(0, 0, w, h, maskPaint);
        // CLEAR 只在离屏位图的软件画布上有效，正是我们要的效果
        c.drawRoundRect(frame, dp(18), dp(18), clearPaint);
        drawCorners(c);
    }

    @Override
    protected void onAttachedToWindow() {
        super.onAttachedToWindow();
        animator = ValueAnimator.ofFloat(0f, 1f);
        animator.setDuration(2000);
        animator.setRepeatMode(ValueAnimator.RESTART);
        animator.setRepeatCount(ValueAnimator.INFINITE);
        animator.setInterpolator(new LinearInterpolator());
        animator.addUpdateListener(a -> {
            progress = (float) a.getAnimatedValue();
            invalidate();
        });
        animator.start();
    }

    @Override
    protected void onDetachedFromWindow() {
        if (animator != null) {
            animator.cancel();
            animator = null;
        }
        if (focusAnim != null) {
            focusAnim.cancel();
            focusAnim = null;
        }
        if (staticLayer != null && !staticLayer.isRecycled()) {
            staticLayer.recycle();
        }
        staticLayer = null;
        super.onDetachedFromWindow();
    }

    @Override
    protected void onDraw(Canvas canvas) {
        int w = getWidth();
        int h = getHeight();
        if (w == 0 || h == 0) return;

        if (staticLayer == null) buildStaticLayer(w, h);
        if (staticLayer != null) canvas.drawBitmap(staticLayer, 0, 0, null);

        drawScanLine(canvas);
        drawFocusRing(canvas);
    }

    private void drawFocusRing(Canvas c) {
        if (focusX < 0 || focusRadius <= 0f || focusAlpha <= 0) return;
        focusPaint.setAlpha(focusAlpha);
        c.drawCircle(focusX, focusY, focusRadius, focusPaint);
        // 中心一个小点，让"对到哪儿"更明确
        focusPaint.setStyle(Paint.Style.FILL);
        focusPaint.setAlpha(Math.min(255, focusAlpha));
        c.drawCircle(focusX, focusY, dp(2.5f), focusPaint);
        focusPaint.setStyle(Paint.Style.STROKE);
    }

    private void drawCorners(Canvas c) {
        float len = dp(24);
        float l = frame.left;
        float t = frame.top;
        float r = frame.right;
        float b = frame.bottom;
        float inset = dp(1.5f);

        // 左上
        c.drawLine(l + inset, t, l + len, t, cornerPaint);
        c.drawLine(l, t + inset, l, t + len, cornerPaint);
        // 右上
        c.drawLine(r - len, t, r - inset, t, cornerPaint);
        c.drawLine(r, t + inset, r, t + len, cornerPaint);
        // 左下
        c.drawLine(l, b - len, l, b - inset, cornerPaint);
        c.drawLine(l + inset, b, l + len, b, cornerPaint);
        // 右下
        c.drawLine(r, b - len, r, b - inset, cornerPaint);
        c.drawLine(r - len, b, r - inset, b, cornerPaint);
    }

    private void drawScanLine(Canvas c) {
        float y = frame.top + frame.height() * progress;
        float pad = dp(8);
        float trailH = dp(56);

        // 扫描线上方拖一条渐隐光带
        trailPaint.setShader(
            new LinearGradient(0, y - trailH, 0, y, 0x002563EB, 0xFF2563EB, Shader.TileMode.CLAMP)
        );
        c.drawRect(frame.left + pad, y - trailH, frame.right - pad, y, trailPaint);

        // 主线
        c.drawLine(frame.left + pad, y, frame.right - pad, y, linePaint);
    }
}
