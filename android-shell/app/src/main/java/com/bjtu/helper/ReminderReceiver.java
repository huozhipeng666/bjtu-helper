package com.bjtu.helper;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.PowerManager;

/**
 * 到点弹通知的广播接收器（由 NotifyScheduler 排进 AlarmManager）。
 *
 * 为什么用 AlarmManager 的广播，而不是 Service / WorkManager：
 *   - 零三方依赖（本壳的原则，见 build.gradle.kts）；
 *   - 提醒要**准时**：WorkManager 有 15 分钟最小周期与批量合并，做不到「上课前 15 分钟」；
 *   - 不需要后台常驻：广播响一下、发一条通知就结束，系统随后可随时回收进程。
 *
 * 每周重复的课由这里自我续排（见 rescheduleNext）：响完排下一次，
 * 网页因此只需推未来一两周的课就能覆盖整学期。
 */
public class ReminderReceiver extends BroadcastReceiver {

    public static final String ACTION_FIRE = "com.bjtu.helper.REMINDER_FIRE";
    /** 稳定的提醒 id（网页给的那条 id 的 requestCode 字符串形式） */
    public static final String EXTRA_TAG = "tag";
    public static final String EXTRA_TITLE = "title";
    public static final String EXTRA_BODY = "body";
    public static final String EXTRA_AT = "at";
    public static final String EXTRA_REPEAT_DAYS = "repeatDays";
    public static final String EXTRA_UNTIL = "until";

    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null) return;
        String title = intent.getStringExtra(EXTRA_TITLE);
        if (title == null || title.isEmpty()) return;
        String body = intent.getStringExtra(EXTRA_BODY);
        String tag = intent.getStringExtra(EXTRA_TAG);
        long at = intent.getLongExtra(EXTRA_AT, 0L);
        int repeatDays = intent.getIntExtra(EXTRA_REPEAT_DAYS, 0);
        long until = intent.getLongExtra(EXTRA_UNTIL, 0L);

        /* Doze 下 alarm 会短暂唤醒 CPU：发通知前持一把短锁，避免刚醒来就被挂起导致通知没发出去。
           锁必须有超时（10s）—— 无超时的 wakeLock 在异常路径上会一直耗电。 */
        PowerManager pm = (PowerManager) context.getSystemService(Context.POWER_SERVICE);
        PowerManager.WakeLock lock = pm == null ? null
                : pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "bjtu:reminder");
        try {
            if (lock != null) lock.acquire(10000L);
            NotifyScheduler.post(context, tag == null ? "bjtu" : tag, title, body == null ? "" : body);
        } finally {
            if (lock != null && lock.isHeld()) lock.release();
        }

        if (repeatDays > 0) rescheduleNext(context, tag, title, body, at, repeatDays, until);
    }

    /**
     * 每周重复：排下一次，直到超过 until（学期最后一周的同一时刻）。
     *
     * ⚠️ 续排用的是新的 tag（tag@下一次时刻）：同一个 PendingIntent requestCode 不能同时
     *    挂在两个时间点上（后一次 set 会覆盖前一次，而且覆盖后下一次就不再有「下一次」）。
     *    id 里带上绝对时刻，天然区分每一周。
     */
    private static void rescheduleNext(Context context, String tag, String title, String body,
                                       long at, int repeatDays, long until) {
        if (tag == null || title == null || at <= 0) return;
        long next = at + repeatDays * NotifyScheduler.DAY_MS;
        if (until > 0 && next > until) return;          // 学期结束，不再排
        NotifyScheduler.scheduleOne(context, tag + "@" + next, title, body, next, repeatDays, until);
    }
}
