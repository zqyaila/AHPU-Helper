package cn.ahpu.erke;

import android.graphics.Rect;
import android.hardware.Camera;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;

import com.journeyapps.barcodescanner.BarcodeView;
import com.journeyapps.barcodescanner.camera.CameraInstance;

import java.lang.reflect.Field;
import java.util.Collections;

/**
 * 扫码界面的相机微调：轻点对焦 + 曝光补偿。
 *
 * 为什么不用 zxing 的 CameraSettings：它只有「连续对焦开/关」「对焦模式」这类开关，
 * 没有「对到某个点」和「把画面调暗」。这两件事只能直接改 Camera.Parameters。
 * 好在 BarcodeView 暴露了 changeCameraParameters(callback)——在相机线程上拿到
 * Parameters、改完由库自己 setParameters，不用另起一套相机管线。
 *
 * 对焦区域（Camera.Area）只告诉算法「往哪儿对」，并不会触发测焦动作，
 * 所以改完区域还得再调一次 Camera.autoFocus()。Camera 对象库里没暴露，
 * 只能从 CameraInstance 的私有字段 cameraManager 反射取（库版本锁定 4.3.0）。
 */
final class ScanCamera {

    private static final String TAG = "ScanCamera";

    /** 对焦/测光区域半边长。坐标范围是 -1000..1000，250 约等于画面 25% 宽 */
    private static final int AREA_HALF = 250;

    interface RangeCallback {
        void onRange(int min, int max, float step, int current);
    }

    private static int minIdx = 0;
    private static int maxIdx = 0;
    private static int curIdx = 0;
    private static float stepEv = 0.5f;

    private ScanCamera() {}

    /**
     * 每次打开扫码界面都从「自动」开始。
     *
     * 不做跨次记忆：上次为了压屏幕反光调到 -3，下次对着白纸扫时画面会黑得
     * 让人以为相机坏了，而那个数值显示得很小、不容易注意到。
     * 同一次界面里切相册/切后台回来则保留当前值（走 current()）。
     */
    static void reset() {
        minIdx = 0;
        maxIdx = 0;
        curIdx = 0;
        stepEv = 0.5f;
    }

    static int min() {
        return minIdx;
    }

    static int max() {
        return maxIdx;
    }

    static float step() {
        return stepEv;
    }

    static int current() {
        return curIdx;
    }

    /**
     * 相机预览起来后调用：读一次曝光范围，并把上次用过的曝光值套回去。
     *
     * 必须等预览起来——CameraInstance 在相机没打开时会直接跳过回调，
     * 早调用就永远等不到结果。
     */
    static void attach(final BarcodeView view, final int preferred, final RangeCallback cb) {
        if (view == null) return;
        try {
            view.changeCameraParameters(p -> {
                final int mn = p.getMinExposureCompensation();
                final int mx = p.getMaxExposureCompensation();
                float st = p.getExposureCompensationStep();
                final float step = st > 0f ? st : 0.5f;
                final int idx = clamp(preferred, mn, mx);

                if (mx > mn) {
                    try {
                        p.setExposureCompensation(idx);
                    } catch (Throwable ignored) {
                        // 个别 ROM 的 Parameters 会拒绝越界值，忽略即可
                    }
                }

                minIdx = mn;
                maxIdx = mx;
                stepEv = step;
                curIdx = idx;

                if (cb != null) {
                    new Handler(Looper.getMainLooper()).post(() -> cb.onRange(mn, mx, step, idx));
                }
                return p;
            });
        } catch (Throwable t) {
            Log.w(TAG, "读取曝光范围失败", t);
        }
    }

    /** 设曝光补偿档位（0 = 不补偿，负数变暗） */
    static void setExposure(final BarcodeView view, int idx) {
        if (view == null) return;
        final int v = clamp(idx, minIdx, maxIdx);
        curIdx = v;
        try {
            view.changeCameraParameters(p -> {
                try {
                    p.setExposureCompensation(v);
                } catch (Throwable ignored) {
                    // 同上：失败就当这次没调
                }
                return p;
            });
        } catch (Throwable t) {
            Log.w(TAG, "设置曝光失败", t);
        }
    }

    /**
     * 轻点对焦：把点击位置换算成相机坐标系的测光/对焦区域，再触发一次单次对焦。
     *
     * 坐标换算说明：Camera.Area 用的是「传感器画面」坐标系，而后摄在竖屏下
     * 传感器是横着的（rotation = 90），所以画面的横轴对应相机的纵轴，要交换。
     * 预览是等比裁切铺满的，严格换算要考虑裁切偏移；但二维码本来就必须落在
     * 取景框里（画面正中 68%），区域又给得比较宽，这点误差不影响对焦结果。
     */
    static void focusAt(final BarcodeView view, float x, float y) {
        if (view == null) return;
        CameraInstance ci = view.getCameraInstance();
        if (ci == null) return;

        float w = Math.max(1, view.getWidth());
        float h = Math.max(1, view.getHeight());
        float nx = x / w * 2000f - 1000f;
        float ny = y / h * 2000f - 1000f;

        int cx;
        int cy;
        int rot = 0;
        try {
            rot = ci.getCameraRotation();
        } catch (Throwable ignored) {
            // 拿不到就按 0 处理，区域仍会落在画面中心附近
        }
        // 后摄竖屏时传感器是横着的，rotation = 90 表示「把传感器画面顺时针转 90° 才正」，
        // 所以屏幕的横轴对应传感器的纵轴，且方向相反（推导见下）。
        // 设屏幕坐标为 (u, v)、传感器坐标为 (sx, sy)，都是 -1..1、y 向下：
        //   rot 90 : u = -sy, v =  sx  →  sx =  v, sy = -u
        //   rot 270: u =  sy, v = -sx  →  sx = -v, sy =  u
        if (rot == 90) {
            cx = Math.round(ny);
            cy = Math.round(-nx);
        } else if (rot == 270) {
            cx = Math.round(-ny);
            cy = Math.round(nx);
        } else if (rot == 180) {
            cx = Math.round(-nx);
            cy = Math.round(-ny);
        } else {
            cx = Math.round(nx);
            cy = Math.round(ny);
        }

        // 区域不能超出 -1000..1000，先把中心点收进可用范围再铺开
        final int half = AREA_HALF;
        int ccx = clamp(cx, -1000 + half, 1000 - half);
        int ccy = clamp(cy, -1000 + half, 1000 - half);
        final Rect area = new Rect(ccx - half, ccy - half, ccx + half, ccy + half);

        try {
            view.changeCameraParameters(p -> {
                if (p.getMaxNumFocusAreas() > 0) {
                    try {
                        p.setFocusAreas(Collections.singletonList(new Camera.Area(area, 1000)));
                    } catch (Throwable ignored) {
                        // 区域非法时厂商实现会抛，跳过
                    }
                }
                if (p.getMaxNumMeteringAreas() > 0) {
                    try {
                        p.setMeteringAreas(Collections.singletonList(new Camera.Area(area, 1000)));
                    } catch (Throwable ignored) {
                        // 同上
                    }
                }
                return p;
            });
        } catch (Throwable t) {
            Log.w(TAG, "设置对焦区域失败", t);
        }

        triggerAutoFocus(ci);
    }

    /**
     * 触发一次单次对焦。连续对焦模式下调用通常也有效，个别机型会拒绝，忽略即可。
     *
     * 一定要丢到库自己的相机线程上执行：Camera1 的 autoFocus/setParameters
     * 不是线程安全的，从 UI 线程直接调有可能和相机线程的 setParameters 撞上，
     * 轻则这次对焦无效，重则某些厂商 HAL 直接崩。反射拿不到线程时退回当前线程。
     */
    private static void triggerAutoFocus(final CameraInstance ci) {
        Runnable job = () -> {
            Camera cam = cameraOf(ci);
            if (cam == null) return;
            try {
                cam.autoFocus((success, camera) -> {
                    // 对焦结果不影响扫码：失败时连续对焦会自己再来一次
                });
            } catch (Throwable t) {
                Log.w(TAG, "触发对焦失败", t);
            }
        };
        if (!postToCameraThread(ci, job)) job.run();
    }

    /** 把任务排进 zxing 的相机线程，保证和 setParameters 串行 */
    private static boolean postToCameraThread(CameraInstance ci, Runnable job) {
        try {
            Field cf = CameraInstance.class.getDeclaredField("cameraThread");
            cf.setAccessible(true);
            Object thread = cf.get(ci);
            if (thread == null) return false;

            Field hf = thread.getClass().getDeclaredField("handler");
            hf.setAccessible(true);
            Handler handler = (Handler) hf.get(thread);
            if (handler == null) return false;

            return handler.post(job);
        } catch (Throwable t) {
            return false;
        }
    }

    /** 从 CameraInstance 里反射拿 Camera 对象（库没提供公开入口） */
    private static Camera cameraOf(CameraInstance ci) {
        try {
            Field f = CameraInstance.class.getDeclaredField("cameraManager");
            f.setAccessible(true);
            Object mgr = f.get(ci);
            if (mgr == null) return null;
            return (Camera) mgr.getClass().getMethod("getCamera").invoke(mgr);
        } catch (Throwable t) {
            return null;
        }
    }

    private static int clamp(int v, int lo, int hi) {
        if (lo > hi) return lo;
        return v < lo ? lo : (v > hi ? hi : v);
    }
}
