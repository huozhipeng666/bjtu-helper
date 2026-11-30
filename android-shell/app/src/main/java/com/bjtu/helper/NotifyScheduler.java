package com.bjtu.helper;

import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.Build;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/**
 * 本地提醒（课程 / DDL）的调度、持久化与通知发送。
 *
 * 为什么提醒由**网页算时间、原生只负责响**：
 *   和小组件（见 WidgetDataStore）同一个理由 —— 登录态只在 WebView 的 localStorage 里，
 *   原生拿不到 token，自己拉接口不现实；而「哪天第几节、第几周有没有课、放假周要不要跳过、
 *   DDL 提前多久提醒」这些口径网页已经算得很清楚（web/src/lib/notifyBridge.ts）。
 *   原生只做两件事：把 {时间, 标题, 正文} 排进 AlarmManager；到点弹通知。
 *   两边永远不会因为「周次口径不一致」而提醒错。
 *
 * 时间口径：网页传的是**绝对 epoch 毫秒**（本地时区算好的），原生不做任何换算。
 *
 * 持久化：计划整包存进 SharedPreferences，两个用途 ——
 *   ① 重启后系统会清空所有 alarm，BootReceiver 据此重排（否则真就成了「重启后不再提醒」）；
 *   ② 再次推送时按上次的 requestCode 逐个 cancel，避免旧提醒残留。
 */
public final class NotifyScheduler {

    /** 通知渠道 id：Android 8+ 必须先建渠道，否则通知根本不显示（且不报错） */
    static final String CHANNEL_ID = "bjtu_reminder";

    private static final String PREFS = "notify";
    private static final String KEY_PLAN = "plan_json";
    private static final String KEY_CODES = "request_codes";
    private static final String KEY_LAST_SYNC = "last_sync_at";

    /**
     * 一次计划里最多排多少条。
     *
     * Android 对每个应用的 alarm 数量有限制（12+ 约 500 条），留出余量钉在 400：
     * 网页侧排「未来 8 周」的课 + 90 天内的 DDL，正常量级在 100~200 条，
     * 400 是防御性上限（网页侧 MAX_PLAN_REMINDERS 与之同值）。
     */
    static final int MAX_REMINDERS = 400;

    /** 每周重复续排用（ReminderReceiver.rescheduleNext）；本项目当前不使用 repeatDays，保留以备将来 */
    static final long DAY_MS = 86400000L;

    private NotifyScheduler() {}

    /* ---------------- 通知渠道 / 发送 ---------------- */

    /** 建通知渠道（幂等，重复调用无副作用）。必须在发通知之前至少调用一次 */
    static void ensureChannel(Context ctx) {
        if (Build.VERSION.SDK_INT < 26) return;   // 8.0 以下没有渠道概念
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        NotificationChannel ch = new NotificationChannel(
                CHANNEL_ID, "课程与 DDL 提醒", NotificationManager.IMPORTANCE_HIGH);
        ch.setDescription("上课前与 DDL 截止前的提醒；可在系统设置里单独关闭");
        ch.enableVibration(true);
        ch.setShowBadge(true);
        /* 锁屏也显示内容：这些提醒本身就是要看的「几点上课 / 几点截止」，
           藏起来等于没用。lockscreenVisibility 只是告诉系统「内容归应用所有」，
           真正的展示与否仍由用户在系统里对渠道的选择决定。 */
        ch.setLockscreenVisibility(Notification.VISIBILITY_PRIVATE);
        nm.createNotificationChannel(ch);
    }

    /**
     * 发一条通知（提醒与「测试通知」共用同一个出口，保证两边的样式与渠道完全一致）。
     *
     * @param tagId 同一条提醒的稳定 id：用它派生通知 id，重复触发会合并而不是堆一列
     */
    static void post(Context ctx, String tagId, String title, String body) {
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null || title == null || title.isEmpty()) return;
        ensureChannel(ctx);

        Intent open = new Intent(ctx, MainActivity.class);
        open.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP
                | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT
                | (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M ? PendingIntent.FLAG_IMMUTABLE : 0);
        /* requestCode 由 tagId 稳定派生：同一条 DDL 的「前一天」「前两小时」是两个不同 id，
           各自点开都回到首页；若都用 0，后建的会覆盖先建的。 */
        PendingIntent pi = PendingIntent.getActivity(ctx, requestCode(tagId), open, flags);

        Notification.Builder b = Build.VERSION.SDK_INT >= 26
                ? new Notification.Builder(ctx, CHANNEL_ID)
                : new Notification.Builder(ctx);
        b.setSmallIcon(R.drawable.ic_notify)
                .setContentTitle(title)
                .setContentText(body == null ? "" : body)
                .setStyle(new Notification.BigTextStyle().bigText(body == null ? "" : body))
                .setAutoCancel(true)
                .setShowWhen(true)
                .setWhen(System.currentTimeMillis())
                .setContentIntent(pi)
                .setCategory(Notification.CATEGORY_REMINDER)
                .setPriority(Notification.PRIORITY_HIGH)
                .setVisibility(Notification.VISIBILITY_PRIVATE);

        try {
            nm.notify(requestCode(tagId), b.build());
        } catch (Exception ignored) {
            /* 没有通知权限（Android 13+ 未授权）时部分 ROM 会抛 SecurityException：静默 */
        }
    }

    /* ---------------- 权限 ---------------- */

    /**
     * 能否发通知。
     *
     * Android 13（API 33）起 POST_NOTIFICATIONS 是运行时权限：没授权时 notify() 会被
     * 系统静默丢弃 —— 既不报错也不显示，用户只会觉得「开了但没提醒」，且完全无从排查。
     */
    static boolean canNotify(Context ctx) {
        if (Build.VERSION.SDK_INT < 33) return true;
        return ctx.checkSelfPermission("android.permission.POST_NOTIFICATIONS")
                == PackageManager.PERMISSION_GRANTED;
    }

    /** 精确闹钟权限（Android 12+ 起需要；没有它就只能用不精确的 setAndAllowWhileIdle） */
    static boolean canExact(Context ctx) {
        if (Build.VERSION.SDK_INT < 31) return true;
        AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
        return am != null && am.canScheduleExactAlarms();
    }

    /* ---------------- 计划写入 / 清空 ---------------- */

    /**
     * 用网页推来的计划**整包替换**本地计划。
     *
     * @return 实际排上的提醒条数
     * @throws Exception JSON 非法时抛出（由桥翻译成给用户看的文案）
     */
    static int apply(Context ctx, String planJson) throws Exception {
        JSONObject plan = new JSONObject(planJson);
        JSONArray arr = plan.optJSONArray("reminders");
        ensureChannel(ctx);

        cancelAll(ctx);   // 先清旧计划：整包替换语义，不做增量比对

        List<Integer> codes = new ArrayList<>();
        int count = 0;
        if (arr != null) {
            long now = System.currentTimeMillis();
            for (int i = 0; i < arr.length() && count < MAX_REMINDERS; i++) {
                JSONObject o = arr.optJSONObject(i);
                if (o == null) continue;
                String id = o.optString("id", "");
                String title = o.optString("title", "");
                if (id.isEmpty() || title.isEmpty()) continue;
                long at = o.optLong("at", 0L);
                /* 过期的不排：网页重推时可能带上「刚好已经响了」的那条，
                   排一个过去的时间会被系统立刻触发（表现为突然弹出一堆旧提醒）。 */
                if (at <= now + 1000L) continue;
                codes.add(requestCode(id));
                scheduleOne(ctx, id, title, o.optString("body", ""), at,
                        o.optInt("repeatDays", 0), o.optLong("until", 0L));
                count += 1;
            }
        }
        prefs(ctx).edit()
                .putString(KEY_PLAN, planJson)
                .putString(KEY_CODES, joinCodes(codes))
                .putLong(KEY_LAST_SYNC, System.currentTimeMillis())
                .commit();
        return count;
    }

    /** 重启 / 覆盖安装 / 改时区后按本地存下的计划重排全部 alarm */
    static void rescheduleAll(Context ctx) {
        String raw = prefs(ctx).getString(KEY_PLAN, null);
        if (raw == null || raw.isEmpty()) return;
        try {
            apply(ctx, raw);
        } catch (Exception e) {
            /* 存的计划坏了：清掉，等下次打开 App 由网页重推 */
            cancelAll(ctx);
        }
    }

    /** 取消全部提醒并清掉计划（用户关掉通知开关时调用） */
    static void cancelAll(Context ctx) {
        AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
        String codes = prefs(ctx).getString(KEY_CODES, "");
        if (am != null && !codes.isEmpty()) {
            for (String s : codes.split(",")) {
                int code;
                try {
                    code = Integer.parseInt(s.trim());
                } catch (NumberFormatException e) {
                    continue;
                }
                PendingIntent pi = buildIntent(ctx, code, "", "", 0L, 0, 0L, PendingIntent.FLAG_NO_CREATE);
                if (pi != null) am.cancel(pi);
            }
        }
        prefs(ctx).edit().remove(KEY_CODES).remove(KEY_PLAN).commit();
    }

    /** 当前计划里的提醒条数（网页显示「已排 N 条」用） */
    static int plannedCount(Context ctx) {
        String codes = prefs(ctx).getString(KEY_CODES, "");
        if (codes.isEmpty()) return 0;
        int n = 0;
        for (String s : codes.split(",")) if (!s.trim().isEmpty()) n += 1;
        return n;
    }

    static long lastSyncAt(Context ctx) {
        return prefs(ctx).getLong(KEY_LAST_SYNC, 0L);
    }

    /* ---------------- 单条调度 ---------------- */

    /**
     * 排一条提醒。
     *
     * repeatDays > 0 表示「每周重复」：响过之后由 ReminderReceiver 自己排下一次，
     * 直到超过 until（学期最后一周）。这样网页只需排未来一两周的课，
     * 就能覆盖整学期 —— 不必把 18 周 × 20 节（360 条）全部塞进 AlarmManager。
     */
    static void scheduleOne(Context ctx, String id, String title, String body,
                            long at, int repeatDays, long until) {
        AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        int code = requestCode(id);
        PendingIntent pi = buildIntent(ctx, code, title, body, at, repeatDays, until,
                PendingIntent.FLAG_UPDATE_CURRENT);
        if (pi == null) return;
        try {
            if (Build.VERSION.SDK_INT >= 31 && !am.canScheduleExactAlarms()) {
                /* 没有精确闹钟权限：退化成「尽量准时」。
                   setAndAllowWhileIdle 仍有约 ±10 分钟的窗口，对「上课前 15 分钟」够用，
                   对「截止前 5 分钟」就不够了 —— 这正是要把该权限状态暴露给网页的原因。 */
                am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi);
            } else if (Build.VERSION.SDK_INT >= 23) {
                am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi);
            } else {
                am.setExact(AlarmManager.RTC_WAKEUP, at, pi);
            }
        } catch (Exception ignored) {
            /* 个别 ROM 会因省电策略拒绝精确闹钟：静默失败，其它提醒继续 */
        }
    }

    /** 构造指向 ReminderReceiver 的 PendingIntent（取消时用 FLAG_NO_CREATE 探测是否存在） */
    private static PendingIntent buildIntent(Context ctx, int code, String title, String body,
                                             long at, int repeatDays, long until, int flags) {
        Intent i = new Intent(ctx, ReminderReceiver.class);
        i.setAction(ReminderReceiver.ACTION_FIRE);
        i.putExtra(ReminderReceiver.EXTRA_TAG, String.valueOf(code));
        i.putExtra(ReminderReceiver.EXTRA_TITLE, title);
        i.putExtra(ReminderReceiver.EXTRA_BODY, body);
        i.putExtra(ReminderReceiver.EXTRA_AT, at);
        i.putExtra(ReminderReceiver.EXTRA_REPEAT_DAYS, repeatDays);
        i.putExtra(ReminderReceiver.EXTRA_UNTIL, until);
        /* requestCode 由 id 稳定派生：同一门课 / 同一条 DDL 重推时命中同一个 PendingIntent，
           不会越推越多；取消时也能按同一份 id 列表精确 cancel。 */
        int pendingFlags = flags | PendingIntent.FLAG_IMMUTABLE;
        return PendingIntent.getBroadcast(ctx, code, i, pendingFlags);
    }

    /** id → 稳定 requestCode（Java 对同一字符串的 hashCode 稳定；取低 31 位避开负数，0 留给兜底） */
    static int requestCode(String id) {
        int h = id == null ? 0 : (id.hashCode() & 0x7fffffff);
        return h == 0 ? 1 : h;
    }

    private static String joinCodes(List<Integer> codes) {
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < codes.size(); i++) {
            if (i > 0) sb.append(',');
            sb.append(codes.get(i));
        }
        return sb.toString();
    }

    private static SharedPreferences prefs(Context ctx) {
        return ctx.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }
}
