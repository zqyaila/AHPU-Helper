package cn.ahpu.erke;

import java.io.IOException;
import java.util.Objects;

/**
 * 只读活动检查的统一会话门（原生层）。
 *
 * 设计要点（与前台/后台是否可见无关，由原生统一管理）：
 *   - OK / RENEWED 才是拿到完整列表；RENEWED 表示经过一次受支持的续期后读取成功。
 *   - 网络失败、超时、服务端异常归 RETRY_LATER：保留旧状态稍后重试，不等同于掉登录。
 *   - 仅当业务端明确说明「会话过期」才抛 Expired；续期只能走 renewAuthorized()，
 *     默认实现直接要求人工认证（本项目学校 CAS 未提供官方后台续期接口）。
 *   - NEED_LOGIN / WRONG_ACCOUNT 后暂停，不反复请求；等本人重新认证后重新 bind。
 *   - 并发检查只让一份执行，其他调用返回 IN_PROGRESS；切换账号后旧结果丢弃（DISCARDED）。
 */
final class ActivitySession<T> {
    public enum Status {
        OK, RENEWED, RETRY_LATER, FORBIDDEN, NEED_LOGIN, WRONG_ACCOUNT,
        SIGNED_OUT, IN_PROGRESS, DISCARDED
    }

    /** 仅当业务端明确说明「会话过期」才抛出 Expired；一般 403/500 不能这样处理。 */
    public static final class Expired extends IOException {
        private static final long serialVersionUID = 1L;
    }

    public static final class Denied extends IOException {
        private static final long serialVersionUID = 1L;
    }

    public static final class UserRequired extends IOException {
        private static final long serialVersionUID = 1L;
    }

    public interface Source<T> {
        /** 已核验、稳定且带认证方命名空间的账号标识（不是显示名，也不是令牌）。 */
        String subject();

        /** 只读活动列表；不能在这里标记已读、发通知、切换当前账号或执行报名等写操作。 */
        T readActivities() throws IOException;

        /**
         * 有官方授权续期能力时才覆盖此方法；必须返回同一账号、对活动接口有效的客户端。
         * 不支持续期、需要验证码/重新同意时抛 UserRequired（默认实现即如此）。
         */
        default Source<T> renewAuthorized() throws IOException {
            throw new UserRequired();
        }
    }

    public interface Sink<T> {
        /** 仅在当前账号下短暂提交本地状态或待通知事件；不要在回调里联网或启动登录页面。 */
        void commit(String subject, Status status, T activities);
    }

    private final class Slot {
        final String subject;
        Source<T> source;
        boolean busy;
        Status paused;

        Slot(Source<T> source) {
            this.source = Objects.requireNonNull(source);
            subject = Objects.requireNonNull(source.subject());
            if (subject.trim().isEmpty()) throw new IllegalArgumentException("Empty subject");
        }
    }

    private Slot current;

    /** 初始恢复、切号或本人重新认证成功时调用；不要在每轮检查前都 bind。 */
    public synchronized void bind(Source<T> verified) {
        current = new Slot(verified);
    }

    public synchronized void logout() {
        current = null;
    }

    /** 与 bind/logout 共用锁，连 A → B → A 也会丢弃第一次 A 的旧结果。 */
    private synchronized Status finish(Slot s, Sink<T> sink, Status status, T data) {
        if (current != s) return Status.DISCARDED;
        sink.commit(s.subject, status, data);
        if (status == Status.NEED_LOGIN || status == Status.WRONG_ACCOUNT) s.paused = status;
        return status;
    }

    /**
     * 并发检查只让一份执行；其他调用返回 IN_PROGRESS，不把它当作「无新增」。
     * 本次最多一次受支持的续期、一次只读重查；网络故障交给调度器退避。
     */
    public Status check(Sink<T> sink) {
        Objects.requireNonNull(sink);
        final Slot s;
        synchronized (this) {
            s = current;
            if (s == null) return Status.SIGNED_OUT;
            if (s.busy) return Status.IN_PROGRESS;
            if (s.paused != null) return s.paused;
            s.busy = true;
        }
        try {
            T data;
            Status success = Status.OK;
            try {
                data = s.source.readActivities();
            } catch (Expired expired) {
                synchronized (this) {
                    if (current != s) return Status.DISCARDED;
                }
                Source<T> fresh = s.source.renewAuthorized();
                if (fresh == null) throw new UserRequired();
                if (!s.subject.equals(fresh.subject())) {
                    return finish(s, sink, Status.WRONG_ACCOUNT, null);
                }
                synchronized (this) {
                    if (current != s) return Status.DISCARDED;
                    s.source = fresh;
                }
                data = fresh.readActivities(); // 只重查一次，不递归 check
                success = Status.RENEWED;
            }
            if (data == null) return finish(s, sink, Status.RETRY_LATER, null);
            return finish(s, sink, success, data);
        } catch (UserRequired | Expired e) {
            return finish(s, sink, Status.NEED_LOGIN, null);
        } catch (Denied e) {
            return finish(s, sink, Status.FORBIDDEN, null);
        } catch (IOException e) {
            return finish(s, sink, Status.RETRY_LATER, null);
        } finally {
            synchronized (this) {
                s.busy = false;
            }
        }
    }
}
