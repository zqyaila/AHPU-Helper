package cn.ahpu.erke;

import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // 必须在 super.onCreate 之前注册自定义插件
        registerPlugin(CasLoginPlugin.class);
        registerPlugin(SystemAlarmPlugin.class);
        registerPlugin(QrScanPlugin.class);
        registerPlugin(AppUpdatePlugin.class);
        registerPlugin(AutoEnrolPlugin.class);
        registerPlugin(KeepAlivePlugin.class);
        registerPlugin(NewActPlugin.class);
        registerPlugin(ObsUploadPlugin.class);
        registerPlugin(GeoFixPlugin.class);
        super.onCreate(savedInstanceState);
        // CapacitorCookies 在 super.onCreate 内安装默认处理器，必须在它之后设置策略。
        JwCookiePolicy.install();
    }

    @Override
    public void onDestroy() {
        // isFinishing 才是"用户真的关掉了"；屏幕旋转、系统回收都不算，
        // 用它区分"正常退出"和"没打招呼就没了"，后者会被记进崩溃日志
        if (isFinishing()) CrashGuard.markClean(this);
        super.onDestroy();
    }
}
