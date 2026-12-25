package cn.ahpu.erke;

import android.app.Application;

/**
 * 进程级入口。装得比 Activity 早，初始化阶段的崩溃也能落到记录里。
 */
public class ErkeApp extends Application {

    @Override
    public void onCreate() {
        super.onCreate();
        CrashGuard.install(this);
        CrashGuard.markBoot(this);
    }
}
