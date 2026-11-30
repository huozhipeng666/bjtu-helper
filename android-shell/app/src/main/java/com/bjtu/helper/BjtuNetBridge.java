package com.bjtu.helper;

import android.util.Base64;
import android.util.Log;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * 原生 HTTP 桥（window.BjtuNet）—— 「手机直连校园网」的那条出口。
 *
 * <h3>为什么需要它</h3>
 * 物理在线 / 物理实验 / 演示实验这三个站点只对校园网开放，而服务器在公网机房，
 * 直连会被学校防火墙丢包。手机连在校园网 WiFi 时本来就能访问它们，但网页里的
 * fetch/XHR 会被同源策略挡住（读不到响应体）。原生 HTTP 没有同源策略，
 * 所以由这一层代发请求，把原始字节回传给服务端解析（解析逻辑仍然只有一份）。
 *
 * <h3>协议</h3>
 * JS 调 {@code BjtuNet.fetch(JSON)}，参数形如
 * {@code {id, url, method, headers:{...}, bodyB64}}；
 * 原生完成后回调 {@code window.__bjtuNetResult(id, JSON)}，JSON 形如
 * {@code {status, headers:{...}, bodyB64, error?}}。
 * 这是**异步回调**而不是返回值：JavascriptInterface 的返回值只能是基本类型，
 * 而且网络请求本来就必须离开主线程。
 *
 * <h3>几条硬性约定</h3>
 * - **不跟随重定向**：跳转由服务端逐跳处理（演示实验的「登录成功」判据就是 302 的 Location）。
 * - **Cookie 由服务端给**：每次请求的 Cookie 头来自服务端的会话池，这里不维护 jar，
 *   否则同一账号在两处各存一份，失效时机对不上。
 * - 回传的 body 是 **base64 原始字节**：页面编码由服务端按平台声明解码
 *   （物理实验站已从 GBK 改成 UTF-8），这里一旦解成字符串就毁了。
 */
public class BjtuNetBridge {

    private static final String TAG = "BjtuNet";
    /** 单个响应体上限，与服务端 MAX_BODY_BYTES(4MB) 留足余量 */
    private static final int MAX_BYTES = 12 * 1024 * 1024;
    private static final int CONNECT_TIMEOUT_MS = 15_000;
    private static final int READ_TIMEOUT_MS = 30_000;

    /** 目标主机白名单（评审 D2，2026-10-23；评审 H7 于 2026-10-29 收紧）。
     *
     *  <h3>为什么从"整个 edu.cn 后缀"改成精确枚举</h3>
     *
     *  原来的口径是 {@code host.endsWith(".edu.cn")} —— 意味着**全国任意高校**
     *  域下的任意主机都被信任。这在纸面上像是"信任教育网"，实际上是一张
     *  几万个主机的通行证：任何一所学校的任何一个被入侵的站点（论坛、旧博客、
     *  学生社团页）都会变成这个桥的合法目标。
     *
     *  这个桥的危险在于它**在设备本地发请求**：
     *    · 不受页面 CSP / connect-src 约束 —— 网页说"只准连本站"，桥不听；
     *    · 响应体以 base64 整包回传给页面，**没有任何 UI 痕迹**；
     *    · 手机往往同时连着校园网/家庭内网，桥就是现成的内网探测器。
     *  也就是说一旦有 XSS，`*.edu.cn` 的宽口径直接把"读一个页面的脚本"
     *  升级成"能打穿全国高校域的设备端 SSRF 原语"。
     *
     *  <h3>现在的口径</h3>
     *
     *  只放行本项目真正会用到的学校站点，**逐个写死**：
     *    · citel.bjtu.edu.cn        CITEL 作业（Moodle）
     *    · phyvlab.bjtu.edu.cn      物理在线作业（Moodle）
     *    · physpace.bjtu.edu.cn:8089 物理演示实验
     *    · 59.64.5.228            物理实验（明文 80，2026-10 起从 wlsy 迁到这个裸 IP）
     *    · 123.121.147.7:88         智慧课程平台（裸 IP，服务端 mis.ts 的默认值）
     *
     *  为什么不做 ".bjtu.edu.cn" 后缀：交大域内同样有论坛、旧站点、外包系统，
     *  没有理由让它们共享这张通行证。新增站点时在这里加一行即可 ——
     *  这个类只在壳里跑，改一次要发版，所以宁可显式而啰嗦。
     *
     *  ⚠️ 与服务端 `server/src/mis.ts` 的 `ALLOWED_REDIRECT_SUFFIXES` **口径不同**
     *  是**故意**的：服务端限制的是"重定向能跳到哪"（要跟随上游 302，必须留余量），
     *  这里限制的是"设备本地能主动连哪"（自己发起，不需要余量）。
     *  把两者写成一致反而是错的 —— 一个求兼容，一个求最小面。
     */
    private static final String[] ALLOWED_HOSTS = {
            "citel.bjtu.edu.cn",
            "phyvlab.bjtu.edu.cn",
            "physpace.bjtu.edu.cn",
            /* 物理实验站 2026-10 迁到裸 IP（旧域名 wlsy.bjtu.edu.cn 已 404，
               保留它只是为了让装了旧版服务端 APK 的用户不至于立刻断掉） */
            "59.64.5.228",
            "wlsy.bjtu.edu.cn"
    };
    /** 带非标准端口的主机（"host:port" 精确匹配） */
    private static final String[] ALLOWED_HOSTPORTS = {
            "physpace.bjtu.edu.cn:8089",
            "123.121.147.7:88"
    };

    private static boolean isAllowedTarget(URL url) {
        String scheme = url.getProtocol() == null ? "" : url.getProtocol().toLowerCase();
        if (!"http".equals(scheme) && !"https".equals(scheme)) return false;
        String host = url.getHost() == null ? "" : url.getHost().toLowerCase();
        if (host.length() == 0) return false;
        int port = url.getPort();
        String hostPort = port == -1 ? host : host + ":" + port;
        /* 先比带端口的形式：physpace 走 8089、bksy 是裸 IP:88，
           这两条不是默认端口，必须整体比对 */
        for (String hp : ALLOWED_HOSTPORTS) {
            if (hostPort.equalsIgnoreCase(hp) || host.equalsIgnoreCase(hp)) return true;
        }
        for (String h : ALLOWED_HOSTS) {
            if (host.equalsIgnoreCase(h)) return true;
        }
        return false;
    }

    private final WebView webView;
    /** 并发 3：一次快照最多并发拉几门课，再多只会把手机网络打满 */
    private final ExecutorService pool = Executors.newFixedThreadPool(3);

    public BjtuNetBridge(WebView webView) {
        this.webView = webView;
    }

    /** 供网页调用：发起一次请求，结果通过 window.__bjtuNetResult 回来 */
    @JavascriptInterface
    public void fetch(final String reqJson) {
        pool.execute(new Runnable() {
            @Override
            public void run() {
                handle(reqJson);
            }
        });
    }

    private void handle(String reqJson) {
        String id = "";
        try {
            JSONObject req = new JSONObject(reqJson);
            id = req.optString("id", "");
            JSONObject out = perform(req);
            deliver(id, out.toString());
        } catch (Throwable t) {
            Log.w(TAG, "原生请求失败: " + t);
            try {
                JSONObject err = new JSONObject();
                err.put("status", 0);
                err.put("headers", new JSONObject());
                err.put("bodyB64", "");
                err.put("error", describe(t));
                deliver(id, err.toString());
            } catch (Throwable ignored) {
                // 连错误对象都构造不出来就算了，服务端会超时降级到中继机器
            }
        }
    }

    private JSONObject perform(JSONObject req) throws Exception {
        URL url = new URL(req.getString("url"));
        /* 白名单在发起连接**之前**判：不合规直接报错，一个字节都不发 */
        if (!isAllowedTarget(url)) {
            /* 报错文案里不列具体白名单：这是给页面看的错误，
               列出来等于把"能打哪些主机"直接写在页面上 */
            throw new IllegalArgumentException("目标主机不在允许范围内");
        }
        HttpURLConnection conn = (HttpURLConnection) url.openConnection();
        conn.setInstanceFollowRedirects(false);
        conn.setConnectTimeout(CONNECT_TIMEOUT_MS);
        conn.setReadTimeout(READ_TIMEOUT_MS);
        conn.setRequestMethod(req.optString("method", "GET"));
        conn.setUseCaches(false);

        boolean acceptEncodingSet = false;
        JSONObject headers = req.optJSONObject("headers");
        if (headers != null) {
            Iterator<String> it = headers.keys();
            while (it.hasNext()) {
                String key = it.next();
                /* Host / Content-Length 由 HttpURLConnection 自己管，硬塞会抛异常 */
                if (key.equalsIgnoreCase("host") || key.equalsIgnoreCase("content-length")) continue;
                if (key.equalsIgnoreCase("accept-encoding")) acceptEncodingSet = true;
                conn.setRequestProperty(key, headers.optString(key, ""));
            }
        }
        /* 不让底层自动 gzip：服务端拿到的是原始字节，解压交给它统一处理 */
        if (!acceptEncodingSet) conn.setRequestProperty("Accept-Encoding", "identity");

        /* ⚠️ 两个坑，2026-10-22 演示实验 405 就是这里踩的：
           1. Android 自带的 org.json 里 `optString("bodyB64","")` 遇到 JSON `null`
              返回的是**字符串 "null"**，不是默认值 —— 于是下面
              `length() > 0` 成立，会给一个本来没有 body 的 GET 写 3 个字节。
           2. `HttpURLConnection.setDoOutput(true)` 会把 **GET 悄悄改成 POST**。
              两者叠加 = 手机出口发出的每个 GET 都变成 POST。物理实验站（ASP.NET）能容忍，
              所以物理实验看起来正常；演示实验的 /phydemo/appointment/ 只认 GET，直接 405。
           服务端已经改成"没有 body 就不发 bodyB64 字段"，但这里也必须修，
           否则以后哪个调用方又传个 null 就重演。 */
        String method = req.optString("method", "GET");
        String bodyB64 = req.isNull("bodyB64") ? "" : req.optString("bodyB64", "");
        boolean methodTakesBody = !"GET".equalsIgnoreCase(method) && !"HEAD".equalsIgnoreCase(method);
        if (bodyB64 != null && bodyB64.length() > 0 && methodTakesBody) {
            byte[] body = Base64.decode(bodyB64, Base64.DEFAULT);
            conn.setDoOutput(true);
            conn.setFixedLengthStreamingMode(body.length);
            OutputStream os = conn.getOutputStream();
            try {
                os.write(body);
                os.flush();
            } finally {
                os.close();
            }
        }

        int status = conn.getResponseCode();

        JSONObject outHeaders = new JSONObject();
        for (Map.Entry<String, List<String>> entry : conn.getHeaderFields().entrySet()) {
            String name = entry.getKey();
            if (name == null) continue;
            List<String> values = entry.getValue();
            if (values == null || values.isEmpty()) continue;
            if (values.size() == 1) {
                outHeaders.put(name, values.get(0));
            } else {
                /* set-cookie 会有多条，必须保留成数组，否则服务端只看到一条，会话就断了一半 */
                JSONArray arr = new JSONArray();
                for (String v : values) arr.put(v);
                outHeaders.put(name, arr);
            }
        }

        InputStream is = status >= 400 ? conn.getErrorStream() : conn.getInputStream();
        byte[] bytes = readAll(is);

        JSONObject out = new JSONObject();
        out.put("status", status);
        out.put("headers", outHeaders);
        out.put("bodyB64", bytes == null ? "" : Base64.encodeToString(bytes, Base64.NO_WRAP));
        conn.disconnect();
        return out;
    }

    private static byte[] readAll(InputStream is) throws Exception {
        if (is == null) return new byte[0];
        ByteArrayOutputStream bos = new ByteArrayOutputStream(8192);
        byte[] buf = new byte[8192];
        int n;
        int total = 0;
        try {
            while ((n = is.read(buf)) > 0) {
                total += n;
                if (total > MAX_BYTES) throw new IllegalStateException("响应体超过 12MB");
                bos.write(buf, 0, n);
            }
        } finally {
            is.close();
        }
        return bos.toByteArray();
    }

    /** 把结果送回网页。evaluateJavascript 必须在主线程，且字符串要按 JS 字面量转义 */
    private void deliver(final String id, final String json) {
        final String js = "window.__bjtuNetResult(" + JSONObject.quote(id) + "," + JSONObject.quote(json) + ")";
        webView.post(new Runnable() {
            @Override
            public void run() {
                try {
                    webView.evaluateJavascript(js, null);
                } catch (Throwable t) {
                    Log.w(TAG, "回传结果失败: " + t);
                }
            }
        });
    }

    private static String describe(Throwable t) {
        String msg = t.getMessage();
        if (msg == null || msg.length() == 0) return t.getClass().getSimpleName();
        return t.getClass().getSimpleName() + ": " + msg;
    }
}
