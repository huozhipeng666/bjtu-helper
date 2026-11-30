package com.bjtu.helper;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/**
 * 开机 / 覆盖安装 / 改时区后重排全部本地提醒。
 *
 * 为什么必须是独立的 receiver，不能塞进 MainActivity：
 *   系统重启会**清空所有 AlarmManager 的 alarm**（这是系统行为，不是 bug），
 *   而用户重启手机之后往往几天不会打开这个 App —— 提醒全靠这里重排，
 *   否则表现就是"昨天还能提醒，今天彻底不响了"，且没有任何地方看得出原因。
 *
 * MY_PACKAGE_REPLACED：覆盖升级同样会清空 alarm，收到这条广播立刻重排，
 * 不必等用户下一次打开 App。
 *
 * TIME_SET / TIMEZONE_CHANGED：提醒时间是**绝对 epoch**（网页按当时的时区算好的），
 * 改时区或手动改时间之后这个绝对值对应的"本地几点"变了。这里重排不会修正它 ——
 * 修正只能靠网页下次推送；但重排至少保证那些已经落在过去的 alarm 不会立刻连环炸响。
 */
public class BootReceiver extends BroadcastReceiver {

    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null || intent.getAction() == null) return;
        String action = intent.getAction();
        if (Intent.ACTION_BOOT_COMPLETED.equals(action)
                || Intent.ACTION_MY_PACKAGE_REPLACED.equals(action)
                || "android.intent.action.QUICKBOOT_POWERON".equals(action)) {
            NotifyScheduler.rescheduleAll(context);
            return;
        }
        if (Intent.ACTION_TIME_CHANGED.equals(action) || Intent.ACTION_TIMEZONE_CHANGED.equals(action)) {
            NotifyScheduler.rescheduleAll(context);
        }
    }
}
