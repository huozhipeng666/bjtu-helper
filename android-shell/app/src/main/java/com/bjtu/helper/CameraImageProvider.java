package com.bjtu.helper;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;

import java.io.File;
import java.io.FileNotFoundException;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;

/**
 * 为 ACTION_IMAGE_CAPTURE 提供可跨进程传递的 content:// 输出 URI（API 24-28）。
 *
 * ## 为什么不用 FileProvider
 *
 * 标准做法是 androidx.core 的 FileProvider，但本壳刻意零三方依赖（见 build.gradle.kts），
 * 引入 androidx.core 会破坏"离线环境也能构建"的约束。Android 框架自带的 ContentProvider
 * 足以实现同样的语义：外部 App 通过 FLAG_GRANT_WRITE_URI_PERMISSION 拿到临时写权限，
 * 全程不暴露 file:// 路径，从根本上规避 FileUriExposedException。
 *
 * ## 为什么不直接用 MediaStore
 *
 * MediaStore.Images.Media.insert() 在 API 29+ 可用且无需权限，但 API 24-28 写入它需要
 * WRITE_EXTERNAL_STORAGE 危险权限，会在用户点"拍照"时额外弹一次系统授权框，
 * 且拒绝后功能直接不可用。这里用应用外部私有目录 + ContentProvider，不需要任何新权限。
 *
 * ## 安全约束
 *
 * 1. provider 自身 exported=false，只有被 Intent 显式授权的相机 App 能访问；
 * 2. 只接受本进程 issue() 登记过的文件名（内存白名单，进程重启即失效）；
 * 3. 文件名正则严格限定为 bjtu_<时间戳>_<8 位随机>.jpg，杜绝 ../ 路径穿越；
 * 4. 只实现 openFile，insert/delete/update/query 全部拒绝。
 *
 * 生命周期说明：临时文件本身不主动删除 —— 相册选图与拍照产物会持续被网页端读取，
 * 过早删除会导致"拍完照识别不出来"。由系统在卸载 App 或清理外部私有目录时回收。
 */
public final class CameraImageProvider extends ContentProvider {

    static final String AUTHORITY = "com.bjtu.helper.camera";
    private static final Uri BASE_URI = Uri.parse("content://" + AUTHORITY + "/images");

    /** 本进程已发放的文件名。ConcurrentHashMap 的 keySet 是线程安全的。 */
    private static final Set<String> ISSUED_NAMES = ConcurrentHashMap.newKeySet();

    /** 与 issue() 生成规则严格对应，防止路径穿越与任意文件读写 */
    private static final String NAME_RE = "bjtu_[0-9]{8}_[0-9]{6}_[0-9a-f]{8}\\.jpg";

    @Override
    public boolean onCreate() {
        return true;
    }

    /**
     * 创建一个空白 jpg 并返回可跨进程传递的 content:// URI。
     * 失败返回 null —— 调用方应据此把"拍照"入口从 chooser 里去掉，而不是崩溃。
     */
    static Uri issue(Context ctx) {
        if (ctx == null) return null;
        String name = "bjtu_"
                + new SimpleDateFormat("yyyyMMdd_HHmmss", Locale.US).format(new Date())
                + "_" + UUID.randomUUID().toString().replace("-", "").substring(0, 8)
                + ".jpg";
        File dir = new File(ctx.getExternalFilesDir(android.os.Environment.DIRECTORY_PICTURES), "camera");
        if (!dir.exists() && !dir.mkdirs()) return null;
        File f = new File(dir, name);
        try {
            // createNewFile 返回 false 表示已存在（随机名碰撞概率极低），此时仍可复用
            if (!f.createNewFile() && !f.exists()) return null;
        } catch (Exception e) {
            return null;
        }
        ISSUED_NAMES.add(name);
        return Uri.withAppendedPath(BASE_URI, name);
    }

    @Override
    public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
        String name = (uri == null) ? null : uri.getLastPathSegment();
        if (name == null || !name.matches(NAME_RE) || !ISSUED_NAMES.contains(name)) {
            throw new FileNotFoundException("Unknown camera image URI");
        }
        File dir = new File(getContext().getExternalFilesDir(android.os.Environment.DIRECTORY_PICTURES), "camera");
        File f = new File(dir, name);
        // 相机 App 以 "w" / "rw" 打开；WebView 读取时会以 "r" 打开
        boolean writable = mode != null && (mode.contains("w") || mode.contains("rw"));
        int flags = writable
                ? ParcelFileDescriptor.MODE_READ_WRITE | ParcelFileDescriptor.MODE_CREATE | ParcelFileDescriptor.MODE_TRUNCATE
                : ParcelFileDescriptor.MODE_READ_ONLY;
        return ParcelFileDescriptor.open(f, flags);
    }

    @Override
    public String getType(Uri uri) {
        return "image/jpeg";
    }

    @Override
    public Cursor query(Uri uri, String[] projection, String selection, String[] selectionArgs, String sortOrder) {
        return null;
    }

    @Override
    public Uri insert(Uri uri, ContentValues values) {
        throw new UnsupportedOperationException("Use CameraImageProvider.issue() instead");
    }

    @Override
    public int delete(Uri uri, String selection, String[] selectionArgs) {
        return 0;
    }

    @Override
    public int update(Uri uri, ContentValues values, String selection, String[] selectionArgs) {
        return 0;
    }
}
