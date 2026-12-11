package com.wordc.app;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.database.Cursor;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.net.LocalSocket;
import android.net.LocalSocketAddress;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.content.pm.ApplicationInfo;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import java.io.ByteArrayInputStream;
import android.database.sqlite.SQLiteDatabase;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.io.OutputStream;
import java.util.zip.GZIPInputStream;
import java.util.zip.GZIPOutputStream;
import java.lang.reflect.Field;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Collections;
import java.util.Comparator;
import java.util.Locale;
import java.util.Set;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.Iterator;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;

import com.wordc.app.sqlite.MomoSqliteBridge;

import org.json.JSONArray;
import org.json.JSONObject;
import java.util.HashMap;
import java.util.Map;

/**
 * 最小 WebView 壳：把 assets/pwa/ 下的 PWA 以真实 https origin 提供给 WebView，
 * 并提供原生文件能力（task-33）：
 *
 * 1) 导出：JS 调 `MomoBridge.saveBase64File(fileName, mime, base64)` → 写入系统「下载」目录下
 *    `WordC/`；API 29+ 用 MediaStore.Downloads（IS_PENDING 事务、无需权限），
 *    API 24–28 用公共 Downloads 目录 + 运行时 WRITE_EXTERNAL_STORAGE；
 *    返回 `ok:<绝对路径>` / `err:<原因>`，IO 在 WebView 的 JS 桥线程执行（非主线程），异常不抛给 JS。
 * 2) 导入：实现 WebChromeClient.onShowFileChooser（ACTION_GET_CONTENT）+ onActivityResult，
 *    Web 侧标准 `<input type=file>` 即可选文件。
 *
 * 为什么不用 file://：file:// 是 opaque origin，IndexedDB 等存储可用性不一致；
 * 这里伪装成 https://appassets.local/...（安全上下文），在 shouldInterceptRequest 里从
 * APK 的 assets/pwa/ 读文件返回。
 */
public class MainActivity extends Activity {

    private static final String ORIGIN = "https://appassets.local";
    private static final String START_URL = ORIGIN + "/index.html";
    private static final String ASSET_ROOT = "pwa/";

    /** 导出目录名（系统「下载」下的子目录） */
    private static final String SAVE_DIR_NAME = "WordC";
    private static final String AUTO_SUBDIR = "auto";
    private static final String AUTO_PREFS = "momo_auto_backup";
    private static final int DIAG_MAX_BYTES = 200 * 1024;
    private static final long AUTO_TOTAL_LIMIT_BYTES = 100L * 1024 * 1024;
    private static final int REQ_FILE_CHOOSER = 1001;
    private static final int REQ_WRITE_STORAGE = 1002;

    private WebView webView;
    /** 0.11.0 M1：原生 SQLite 主库桥（异步 requestId 回调；不阻塞 UI 线程） */
    private MomoSqliteBridge sqliteBridge;
    /** 文件选择回调（一次性） */
    private ValueCallback<Uri[]> filePathCallback;

    /** AiApi（AI 生成内容直连）后台线程池与在途请求表（task-72） */
    /** 2026-12-09：文件导出桥引用，用于 onDestroy 回收未完成的流式导出会话 */
    private volatile FileBridge fileBridgeRef = null;

    private final ExecutorService aiExecutor = Executors.newCachedThreadPool();
    private final ConcurrentHashMap<String, Future<?>> aiFutures = new ConcurrentHashMap<String, Future<?>>();
    private final ConcurrentHashMap<String, HttpURLConnection> aiConnections =
            new ConcurrentHashMap<String, HttpURLConnection>();
    private static final String AI_PREFS = "momo_ai";
    private static final String AI_HOSTS_KEY = "allowed_hosts";
    private static final String AI_DEFAULT_HOST = "api.deepseek.com";
    private static final int AI_TIMEOUT_MS = 60000;
    private static final int AI_MAX_RESPONSE_BYTES = 8 * 1024 * 1024;

    /** MomoApi（墨墨 API 原生直连）后台线程池与在途请求表 */
    private final ExecutorService apiExecutor = Executors.newCachedThreadPool();
    private final ConcurrentHashMap<String, Future<?>> apiFutures = new ConcurrentHashMap<String, Future<?>>();
    private final ConcurrentHashMap<String, HttpURLConnection> apiConnections =
            new ConcurrentHashMap<String, HttpURLConnection>();

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        webView = new WebView(this);
        // 仅 debuggable 包允许 WebView CDP/DevTools，便于脚本化真机诊断；release 保持关闭。
        try {
            if ((getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0) {
                WebView.setWebContentsDebuggingEnabled(true);
                startCdpProxy();
            }
        } catch (Throwable ignored) { }
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);          // localStorage / sessionStorage
        settings.setDatabaseEnabled(true);            // 兼容旧 WebView 的 IndexedDB 开关
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMediaPlaybackRequiresUserGesture(true);
        settings.setSupportZoom(false);
        settings.setBuiltInZoomControls(false);
        settings.setUseWideViewPort(true);
        settings.setLoadWithOverviewMode(true);
        settings.setTextZoom(100);                    // 尊重页面自身字号设置

        // 原生文件导出桥（JS 通过 window.MomoBridge 调用）
        FileBridge fileBridge = new FileBridge();
        fileBridgeRef = fileBridge; // 2026-12-09：供 onDestroy 回收流式会话
        webView.addJavascriptInterface(fileBridge, "MomoBridge");
        fileBridge.runStartupSelfTestOnce();
        // 墨墨 API 原生直连桥（CORS 绕行；白名单只允许 open.maimemo.com）
        webView.addJavascriptInterface(new MomoApiBridge(), "MomoApi");
        // AI 生成内容原生直连桥（独立 allowlist，默认只允许 api.deepseek.com；自定义 host 需原生确认）
        webView.addJavascriptInterface(new AiApiBridge(), "AiApi");
        // 0.11.0 M1：原生 SQLite 主库桥（health/query/exec/tx/backup/integrity; JS Promise wrapper 在 data 层）
        sqliteBridge = new MomoSqliteBridge(this, webView);
        webView.addJavascriptInterface(sqliteBridge, "MomoSqlite");

        // 原生文件导入（<input type=file>）
        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback,
                                             FileChooserParams params) {
                if (filePathCallback != null) {
                    filePathCallback.onReceiveValue(null);
                    filePathCallback = null;
                }
                filePathCallback = callback;

                Intent intent = new Intent(Intent.ACTION_GET_CONTENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);

                String[] acceptTypes = params != null ? params.getAcceptTypes() : null;
                if (acceptTypes != null && acceptTypes.length > 0) {
                    String first = acceptTypes[0] == null ? "" : acceptTypes[0].trim();
                    intent.setType(first.isEmpty() || "*/*".equals(first) ? "*/*" : first);
                    if (acceptTypes.length > 1) {
                        intent.putExtra(Intent.EXTRA_MIME_TYPES, acceptTypes);
                    }
                } else {
                    intent.setType("*/*");
                }
                if (params != null
                        && params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE) {
                    intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                }

                try {
                    startActivityForResult(Intent.createChooser(intent, "选择文件"), REQ_FILE_CHOOSER);
                } catch (ActivityNotFoundException e) {
                    filePathCallback = null;
                    try {
                        callback.onReceiveValue(null);
                    } catch (Throwable ignored) {
                    }
                    return false;
                }
                return true;
            }
        });

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageFinished(WebView view, String url) {
                // task-174：APK 升级后旧 Service Worker 可能继续喂旧缓存（与新 chunk 混用导致 React #310 黑屏）。
                // 若当前页受 SW 控制：注销全部 SW + 清 caches，然后重载一次拿最新 assets（APK 本身离线 assets 不受影响）。
                if (!swCacheChecked) {
                    swCacheChecked = true;
                    try {
                        view.evaluateJavascript(
                                "(function(){try{return (navigator.serviceWorker && navigator.serviceWorker.controller) ? '1' : '0';}catch(e){return '0';}})()",
                                value -> {
                                    if (!"\"1\"".equals(value) && !"1".equals(value)) return;
                                    view.clearCache(true);
                                    view.evaluateJavascript(
                                            "(async function(){try{var rs=await navigator.serviceWorker.getRegistrations();await Promise.all(rs.map(function(r){return r.unregister();}));if(window.caches){var ks=await caches.keys();await Promise.all(ks.map(function(k){return caches.delete(k);}));}}catch(e){}})()",
                                            null);
                                    view.postDelayed(view::reload, 400);
                                });
                    } catch (Throwable ignored) {
                    }
                }
            }

            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (uri != null && "appassets.local".equals(uri.getHost())) {
                    return serveFromAssets(uri);
                }
                return null;
            }

            // 用 String 版本重载：API 23 编译桩里没有 WebResourceRequest 版本（API 24+ 才有），
            // 系统在 API 24+ 会同时回调带 WebResourceRequest 的重载，String 版本仍会被调用，行为一致。
            @SuppressWarnings("deprecation")
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                if (url == null) return false;
                Uri uri = Uri.parse(url);
                if ("appassets.local".equals(uri.getHost())) return false; // 站内，交给 WebView
                // 外部链接（如词库许可/资料链接）交给系统浏览器，避免把壳变成浏览器
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, uri));
                } catch (Exception ignored) {
                }
                return true;
            }
        });

        setContentView(webView);
        webView.loadUrl(START_URL);
    }

    // =====================================================================
    // 原生文件导出桥
    // =====================================================================

    /**
     * JS 桥：`window.MomoBridge.isNativeApp()` / `window.MomoBridge.saveBase64File(...)`。
     * @JavascriptInterface 方法在 WebView 的 JavaBridge 线程执行（非主线程），可直接做 IO；
     * 任何异常都转成 `err:` 字符串返回，绝不抛给 JS。
     */
    private class FileBridge {

        @JavascriptInterface
        public String isNativeApp() {
            return "momo-apk";
        }

        /**
         * 2026-12-08：根级页面（首页）按返回键时，由 JS 显式请求退出应用。
         *
         * 为什么不能让 JS 返回 false 交给 fallbackBack()：
         * fallbackBack() 会先 webView.goBack()，而我们用的是 SPA 自己的路由层级，
         * 浏览历史里可能残留深层页面 → 表现为「返回到时间上的上一页」。
         * 因此根级时由 JS 明确要求退出。
         */
        /**
         * 2026-12-11 用户需求：支持「数据库文件直出」（.db）。
         *
         * 相比导出 JSON（42MB → gzip 7MB），直接复制 SQLite 文件最快、最小，
         * 适合快速完整备份 / 应急手工恢复。
         *
         * 关键点：必须先做 WAL checkpoint，否则新写入还在 momo.db-wal 里，
         * 只拷主库会丢最近数据。这里用独立连接执行 `PRAGMA wal_checkpoint(TRUNCATE)`，
         * 并回报 checkpoint 后 -wal 的剩余字节数（非 0 说明有连接占用，可能不完整）。
         */
        @JavascriptInterface
        public String exportSqliteDb(String fileName) {
            try {
                File db = getDatabasePath("momo.db");
                if (!db.exists()) return "err:数据库文件不存在（可能尚未启用 SQLite 模式）";

                // 1) WAL checkpoint：把 -wal 内容合并回主库
                long walLeft = -1;
                try {
                    SQLiteDatabase conn = SQLiteDatabase.openDatabase(
                            db.getAbsolutePath(), null, SQLiteDatabase.OPEN_READWRITE);
                    try {
                        android.database.Cursor c = conn.rawQuery("PRAGMA wal_checkpoint(TRUNCATE)", null);
                        if (c != null) {
                            try {
                                if (c.moveToFirst()) walLeft = c.getLong(1);
                            } finally {
                                c.close();
                            }
                        }
                    } finally {
                        conn.close();
                    }
                } catch (Throwable ignored) {
                    walLeft = -2; // checkpoint 没能执行，仍然继续导出主库
                }

                File wal = new File(db.getAbsolutePath() + "-wal");
                long walBytes = wal.exists() ? wal.length() : 0;

                // 2) 清理过期幂等日志（导出前做一次，保证副本不含陈旧数据）
                File source = db;
                File compact = null;
                try {
                    SQLiteDatabase conn = SQLiteDatabase.openDatabase(
                            db.getAbsolutePath(), null, SQLiteDatabase.OPEN_READWRITE);
                    try {
                        long cutoff = System.currentTimeMillis()
                                - com.wordc.app.sqlite.MomoSqliteOpenHelper.clientOpsTtlMs();
                        conn.execSQL("DELETE FROM client_ops WHERE at < " + cutoff);
                    } finally {
                        conn.close();
                    }
                    /*
                     * 3) VACUUM INTO：生成**紧凑副本**（顺带回收已删页），
                     * 否则直接拷原文件会保留空洞页，体积虚高。
                     * VACUUM INTO 需 SQLite 3.27+（Android 10+）；失败则退回直拷主库。
                     */
                    File dir = new File(getCacheDir(), "export-tmp");
                    if (!dir.exists()) dir.mkdirs();
                    compact = new File(dir, "db-export-" + System.currentTimeMillis() + ".db");
                    try {
                        SQLiteDatabase conn2 = SQLiteDatabase.openDatabase(
                                db.getAbsolutePath(), null, SQLiteDatabase.OPEN_READWRITE);
                        try {
                            String escaped = compact.getAbsolutePath().replace("'", "''");
                            conn2.execSQL("VACUUM INTO '" + escaped + "'");
                            if (compact.exists() && compact.length() > 0) source = compact;
                        } finally {
                            conn2.close();
                        }
                    } catch (Throwable ignored) {
                        // 老系统不支持 VACUUM INTO：保留 source=db（直拷）
                        if (compact != null && compact.exists()) {
                            //noinspection ResultOfMethodCallIgnored
                            compact.delete();
                        }
                        compact = null;
                    }
                } catch (Throwable ignored) {
                    source = db;
                }

                // 4) 流式复制到「下载」（内存恒定，不经过 base64）
                String safeName = sanitizeFileName(fileName);
                java.io.FileInputStream in = new java.io.FileInputStream(source);
                try {
                    String ret = saveStreamViaMediaStore(safeName, "application/octet-stream", in, source.length());
                    if (ret.startsWith("ok:")) {
                        return ret + "|wal:" + walBytes + "|checkpoint:" + walLeft;
                    }
                    return ret;
                } finally {
                    try {
                        in.close();
                    } catch (Throwable ignored) {
                    }
                    if (compact != null) {
                        //noinspection ResultOfMethodCallIgnored
                        compact.delete();
                    }
                }
            } catch (Throwable t) {
                return "err:" + t.getClass().getSimpleName()
                        + (t.getMessage() == null ? "" : ":" + t.getMessage());
            }
        }

        @JavascriptInterface
        public String exitApp() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    finish();
                }
            });
            return "ok";
        }

        @JavascriptInterface
        public String saveBase64File(String fileName, String mime, String base64) {
            if (fileName == null || fileName.trim().isEmpty()) return "err:文件名不能为空";
            if (base64 == null || base64.isEmpty()) return "err:文件内容为空";

            final byte[] data;
            try {
                data = Base64.decode(base64, Base64.DEFAULT);
            } catch (IllegalArgumentException e) {
                return "err:base64 解码失败";
            }
            if (data.length == 0) return "err:文件内容为空";

            String safeName = sanitizeFileName(fileName);
            String safeMime = (mime == null || mime.trim().isEmpty())
                    ? "application/octet-stream" : mime.trim();

            try {
                if (Build.VERSION.SDK_INT >= 29) {
                    return saveViaMediaStore(safeName, safeMime, data);
                }
                return saveViaPublicDir(safeName, data);
            } catch (Throwable t) {
                String msg = t.getMessage();
                return "err:" + t.getClass().getSimpleName() + (msg == null ? "" : ":" + msg);
            }
        }

        // =================================================================
        // 2026-12-09：流式分块写入（修导出 OOM，替代一次性 base64）
        //
        // 背景：`saveBase64File` 需要把整个文件 base64 后一次性传入，
        // WebView 侧要同时持有 JSON + 字节数组 + base64 字符串 + Blob 多副本，
        // 峰值约为原文 4–5 倍 → 数据量大时 OOM 崩溃。
        //
        // 新接口（JS 侧分块调用，原生逐块落盘，内存恒定）：
        //   beginStreamFile(name, mime)      → "ok:<token>"
        //   appendStreamFile(token, base64)  → "ok:<累计字节>" | "err:..."
        //   endStreamFile(token, commit)     → "ok:<路径>" | "err:..."
        // token 用递增 int 标识会话；未提交则删除半成品。
        // =================================================================

        private final java.util.Map<Integer, StreamWrite> streams =
                java.util.Collections.synchronizedMap(new java.util.HashMap<Integer, StreamWrite>());
        private int streamSeq = 1000;

        private class StreamWrite {
            final String fileName;
            final String mime;
            final File tmpFile;
            final FileOutputStream out;
            long bytes = 0;
            boolean broken = false;

            StreamWrite(String fileName, String mime, File tmpFile, FileOutputStream out) {
                this.fileName = fileName;
                this.mime = mime;
                this.tmpFile = tmpFile;
                this.out = out;
            }
        }

        /** 开始一次流式写入；先写 app 私有目录的临时文件，提交时再搬进「下载」。 */
        @JavascriptInterface
        public String beginStreamFile(String fileName, String mime) {
            if (fileName == null || fileName.trim().isEmpty()) return "err:文件名不能为空";
            try {
                File dir = new File(getCacheDir(), "export-tmp");
                if (!dir.exists() && !dir.mkdirs()) return "err:无法创建临时目录";
                // 目录里只保留本次会话的临时文件，避免历史残留
                File[] stale = dir.listFiles();
                if (stale != null) {
                    for (File f : stale) {
                        //noinspection ResultOfMethodCallIgnored
                        f.delete();
                    }
                }
                File tmp = new File(dir, "export-" + System.currentTimeMillis() + ".tmp");
                FileOutputStream out = new FileOutputStream(tmp);
                int token = streamSeq++;
                streams.put(token, new StreamWrite(fileName, mime, tmp, out));
                return "ok:" + token;
            } catch (Throwable t) {
                return "err:" + t.getClass().getSimpleName() + (t.getMessage() == null ? "" : ":" + t.getMessage());
            }
        }

        /** 追加一块（base64）；返回累计写入字节数。 */
        @JavascriptInterface
        public String appendStreamFile(int token, String base64) {
            StreamWrite sw = streams.get(token);
            if (sw == null) return "err:写入会话不存在";
            if (sw.broken) return "err:会话已失效";
            if (base64 == null || base64.isEmpty()) return "ok:" + sw.bytes;
            try {
                byte[] chunk = Base64.decode(base64, Base64.DEFAULT);
                sw.out.write(chunk);
                sw.bytes += chunk.length;
                return "ok:" + sw.bytes;
            } catch (Throwable t) {
                sw.broken = true;
                return "err:" + t.getClass().getSimpleName() + (t.getMessage() == null ? "" : ":" + t.getMessage());
            }
        }

        /** 2026-12-09：回收所有未完成的流式会话（避免句柄/临时文件泄漏）。 */
        void releaseStreams() {
            java.util.List<Integer> tokens;
            synchronized (streams) {
                tokens = new java.util.ArrayList<Integer>(streams.keySet());
            }
            for (Integer token : tokens) {
                endStreamFile(token == null ? -1 : token, false);
            }
        }

        /** 结束写入。commit=true 时把临时文件搬进「下载」目录并返回路径。 */
        @JavascriptInterface
        public String endStreamFile(int token, boolean commit) {
            StreamWrite sw = streams.remove(token);
            if (sw == null) return "err:写入会话不存在";
            try {
                sw.out.flush();
                try {
                    sw.out.getFD().sync();
                } catch (Throwable ignored) {
                }
                sw.out.close();
            } catch (Throwable ignored) {
            }
            if (!commit || sw.broken) {
                //noinspection ResultOfMethodCallIgnored
                sw.tmpFile.delete();
                return sw.broken ? "err:写入过程中出错，已取消" : "err:已取消";
            }
            try {
                String safeName = sanitizeFileName(sw.fileName);
                String safeMime = (sw.mime == null || sw.mime.trim().isEmpty())
                        ? "application/octet-stream" : sw.mime.trim();
                java.io.FileInputStream in = new java.io.FileInputStream(sw.tmpFile);
                try {
                    if (Build.VERSION.SDK_INT >= 29) {
                        return saveStreamViaMediaStore(safeName, safeMime, in, sw.bytes);
                    }
                    return saveStreamViaPublicDir(safeName, in, sw.bytes);
                } finally {
                    try {
                        in.close();
                    } catch (Throwable ignored) {
                    }
                }
            } catch (Throwable t) {
                return "err:" + t.getClass().getSimpleName() + (t.getMessage() == null ? "" : ":" + t.getMessage());
            } finally {
                //noinspection ResultOfMethodCallIgnored
                sw.tmpFile.delete();
            }
        }

        /** 流式写入 MediaStore（API 29+）：边读边写，内存恒定。 */
        private String saveStreamViaMediaStore(String fileName, String mime, java.io.InputStream in, long total) {
            ContentResolver resolver = getContentResolver();
            Uri collection = downloadsCollection();
            String finalName = uniqueNameInDownloads(fileName);

            ContentValues values = new ContentValues();
            values.put(MediaStore.MediaColumns.DISPLAY_NAME, finalName);
            values.put(MediaStore.MediaColumns.MIME_TYPE, mime);
            values.put("relative_path", Environment.DIRECTORY_DOWNLOADS + "/" + SAVE_DIR_NAME);
            values.put("is_pending", 1);

            Uri item = resolver.insert(collection, values);
            if (item == null) return "err:无法创建下载文件（MediaStore 返回空）";

            OutputStream out = null;
            try {
                out = resolver.openOutputStream(item);
                if (out == null) {
                    resolver.delete(item, null, null);
                    return "err:无法写入下载文件";
                }
                byte[] buf = new byte[64 * 1024];
                int n;
                long written = 0;
                while ((n = in.read(buf)) > 0) {
                    out.write(buf, 0, n);
                    written += n;
                }
                out.flush();
                if (total > 0 && written != total) {
                    try {
                        resolver.delete(item, null, null);
                    } catch (Throwable ignored) {
                    }
                    return "err:写入字节数不一致（" + written + "/" + total + "）";
                }
            } catch (IOException e) {
                try {
                    resolver.delete(item, null, null);
                } catch (Throwable ignored) {
                }
                return "err:写入失败:" + e.getClass().getSimpleName();
            } finally {
                if (out != null) {
                    try {
                        out.close();
                    } catch (IOException ignored) {
                    }
                }
            }

            ContentValues done = new ContentValues();
            done.put("is_pending", 0);
            // 2026-12-09 审计修复：检查提交结果，失败则回滚，避免残留 .pending- 文件
            int updated = resolver.update(item, done, null, null);
            if (updated <= 0) {
                try {
                    resolver.delete(item, null, null);
                } catch (Throwable ignored) {
                }
                return "err:文件提交失败（is_pending 未清除），已回滚";
            }
            return "ok:" + publicFilePath(finalName);
        }

        /** 流式写入公共 Downloads（API 24–28）。 */
        @SuppressWarnings("deprecation")
        private String saveStreamViaPublicDir(String fileName, java.io.InputStream in, long total) {
            if (checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE)
                    != PackageManager.PERMISSION_GRANTED) {
                runOnUiThread(new Runnable() {
                    @Override
                    public void run() {
                        if (Build.VERSION.SDK_INT < 29) {
                            requestPermissions(
                                    new String[]{Manifest.permission.WRITE_EXTERNAL_STORAGE},
                                    REQ_WRITE_STORAGE);
                        }
                    }
                });
                return "err:需要存储权限，已弹出授权；授权后请重试导出";
            }
            File dir = new File(Environment.getExternalStoragePublicDirectory(
                    Environment.DIRECTORY_DOWNLOADS), SAVE_DIR_NAME);
            if (!dir.exists() && !dir.mkdirs()) return "err:无法创建下载目录";
            File target = new File(dir, uniqueNameInDir(dir, fileName));
            FileOutputStream out = null;
            try {
                out = new FileOutputStream(target);
                byte[] buf = new byte[64 * 1024];
                int n;
                long written = 0;
                while ((n = in.read(buf)) > 0) {
                    out.write(buf, 0, n);
                    written += n;
                }
                out.flush();
                if (total > 0 && written != total) {
                    //noinspection ResultOfMethodCallIgnored
                    target.delete();
                    return "err:写入字节数不一致（" + written + "/" + total + "）";
                }
                return "ok:" + target.getAbsolutePath();
            } catch (IOException e) {
                //noinspection ResultOfMethodCallIgnored
                target.delete();
                return "err:写入失败:" + e.getClass().getSimpleName();
            } finally {
                if (out != null) {
                    try {
                        out.close();
                    } catch (IOException ignored) {
                    }
                }
            }
        }

        // =================================================================
        // 自动备份 / 诊断（task-253）
        // =================================================================

        /** 静默保存自动备份到内部 getFilesDir()/auto-backups/（gzip）。 */
        @JavascriptInterface
        public String saveAutoBackup(String fileName, String base64) {
            if (fileName == null || fileName.trim().isEmpty()) return "err:文件名不能为空";
            if (base64 == null || base64.isEmpty()) return "err:文件内容为空";
            final byte[] data;
            try {
                data = Base64.decode(base64, Base64.DEFAULT);
            } catch (IllegalArgumentException e) {
                return "err:base64 解码失败";
            }
            if (data.length == 0) return "err:文件内容为空";
            String safeName = autoFileName(fileName);
            FileOutputStream out = null;
            File tmp = null;
            try {
                byte[] compressed = gzip(data);
                File dir = internalAutoDir();
                File target = new File(dir, safeName);
                // D-P0-2：同名不覆盖；先写 tmp，fsync 后原子 rename，避免截断旧备份。
                if (target.exists()) return "err:目标已存在";
                tmp = new File(dir, safeName + ".tmp-" + System.currentTimeMillis());
                out = new FileOutputStream(tmp);
                out.write(compressed);
                out.flush();
                out.getFD().sync();
                out.close();
                out = null;
                // 写后回读校验，防止半截文件被 rename 成正式备份。
                byte[] written = readAll(tmp);
                if (written.length != compressed.length) throw new IOException("readback size mismatch");
                for (int i = 0; i < written.length; i++) {
                    if (written[i] != compressed[i]) throw new IOException("readback mismatch");
                }
                if (!tmp.renameTo(target)) throw new IOException("rename failed");
                tmp = null;
                return "ok:" + target.getAbsolutePath();
            } catch (Throwable t) {
                return "err:" + t.getClass().getSimpleName();
            } finally {
                if (out != null) { try { out.close(); } catch (IOException ignored) {} }
                if (tmp != null) { try { tmp.delete(); } catch (Throwable ignored) {} }
            }
        }

        /** 静默写原始诊断文件到内部 getFilesDir()/（覆盖写，不压缩）。 */
        @JavascriptInterface
        public String saveDiagnosticFile(String fileName, String text) {
            if (fileName == null || fileName.trim().isEmpty()) return "err:文件名不能为空";
            if (text == null) return "err:内容为空";
            String safeName = sanitizeFileName(fileName);
            if (!safeName.endsWith(".json")) safeName = safeName + ".json";
            try {
                File target = new File(getFilesDir(), safeName);
                FileOutputStream out = new FileOutputStream(target);
                out.write(text.getBytes("UTF-8"));
                out.flush();
                out.close();
                return "ok:" + target.getAbsolutePath();
            } catch (Throwable t) {
                return "err:" + t.getClass().getSimpleName();
            }
        }

        /** 读取内部 diag-storage.json（供 UI 展示/复制/截图）。 */
        @JavascriptInterface
        public String readDiagnosticFile() {
            return readInternalText("diag-storage.json");
        }

        /** 把某份内部备份（解压后原始 JSON）显式导出到 Download（现有 MediaStore 保存桥）。 */
        @JavascriptInterface
        public String exportBackupToDownloads(String fileName) {
            if (fileName == null || fileName.trim().isEmpty()) return "err:文件名为空";
            String text = readAutoBackup(fileName);
            if (text == null || text.startsWith("err:")) return text == null ? "err:备份不存在" : text;
            String outName = fileName.endsWith(".gz") ? fileName.substring(0, fileName.length() - 3) : fileName;
            if (!outName.endsWith(".json")) outName = outName + ".json";
            try {
                return saveBase64File(outName, "application/json", Base64.encodeToString(text.getBytes("UTF-8"), Base64.NO_WRAP));
            } catch (Throwable t) {
                return "err:" + t.getClass().getSimpleName();
            }
        }

        /** 列出内部自动备份：[{name,size,mtime,modified,path}]，按 mtime 倒序。 */
        @JavascriptInterface
        public String listAutoBackups() {
            JSONArray arr = new JSONArray();
            try {
                for (AutoEntry e : autoEntries()) {
                    JSONObject o = new JSONObject();
                    o.put("name", e.name);
                    o.put("size", e.size);
                    o.put("mtime", e.mtime);
                    o.put("modified", e.mtime);
                    o.put("path", e.path);
                    arr.put(o);
                }
            } catch (Throwable t) {
                return "err:" + t.getClass().getSimpleName();
            }
            return arr.toString();
        }

        /** 读取内部自动备份（gzip 解压后文本）；找不到返回 err。 */
        @JavascriptInterface
        public String readAutoBackup(String fileName) {
            if (fileName == null || fileName.trim().isEmpty()) return "err:文件名为空";
            String safeName = autoFileName(fileName);
            try {
                File f = new File(internalAutoDir(), safeName);
                if (!f.isFile()) return "err:自动备份不存在";
                byte[] raw = readAll(f);
                java.io.ByteArrayOutputStream bos = new java.io.ByteArrayOutputStream();
                InputStream src;
                try {
                    src = new GZIPInputStream(new java.io.ByteArrayInputStream(raw));
                } catch (IOException notGzip) {
                    src = new java.io.ByteArrayInputStream(raw);
                }
                byte[] buf = new byte[8192];
                int n;
                while ((n = src.read(buf)) > 0) bos.write(buf, 0, n);
                src.close();
                return new String(bos.toByteArray(), "UTF-8");
            } catch (Throwable t) {
                return "err:" + t.getClass().getSimpleName();
            }
        }

        /** 删除一个内部自动备份。 */
        @JavascriptInterface
        public String deleteAutoBackup(String fileName) {
            if (fileName == null || fileName.trim().isEmpty()) return "err:文件名为空";
            String safeName = autoFileName(fileName);
            try {
                File f = new File(internalAutoDir(), safeName);
                return f.isFile() && f.delete() ? "ok" : "err:自动备份不存在";
            } catch (Throwable t) {
                return "err:" + t.getClass().getSimpleName();
            }
        }

        /** checkpoint/content/pre-restore/tmp 不占普通自动备份配额（D-P0-4）。 */
        private boolean isProtectedAutoName(String name) {
            if (name == null) return false;
            return name.startsWith("sqlite-")
                    || name.contains("checkpoint-")
                    || name.contains("content-")
                    || name.contains("pre-restore-")
                    || name.contains(".partial")
                    || name.contains(".tmp-");
        }

        /** 保留最近 keep 份且总大小 ≤100MB（内部备份）；保护 checkpoint/内容/恢复前快照。 */
        @JavascriptInterface
        public String pruneAutoBackups(int keep) {
            int safeKeep = keep < 0 ? 0 : keep;
            try {
                List<AutoEntry> entries = autoEntries();
                int deleted = 0;
                int quotaUsed = 0;
                long total = 0;
                for (int i = 0; i < entries.size(); i++) {
                    AutoEntry e = entries.get(i);
                    if (isProtectedAutoName(e.name)) continue;
                    boolean shouldKeep = quotaUsed < safeKeep && (total + e.size) <= AUTO_TOTAL_LIMIT_BYTES;
                    if (shouldKeep) { quotaUsed++; total += e.size; continue; }
                    File f = new File(e.path);
                    if (f.isFile() && f.delete()) deleted++;
                }
                return "ok:" + deleted;
            } catch (Throwable t) {
                return "err:" + t.getClass().getSimpleName();
            }
        }

        @JavascriptInterface
        public String getFlag(String key) {
            if (key == null || key.isEmpty()) return "";
            try {
                SharedPreferences sp = getSharedPreferences(AUTO_PREFS, MODE_PRIVATE);
                return sp.getString(key, "");
            } catch (Throwable t) {
                return "";
            }
        }

        @JavascriptInterface
        public String setFlag(String key, String value) {
            if (key == null || key.isEmpty()) return "err:key 为空";
            try {
                SharedPreferences sp = getSharedPreferences(AUTO_PREFS, MODE_PRIVATE);
                sp.edit().putString(key, value == null ? "" : value).apply();
                return "ok";
            } catch (Throwable t) {
                return "err:" + t.getClass().getSimpleName();
            }
        }

        /** WebView 存储诊断：递归扫描 app_webview，找所有 IndexedDB 目录/leveldb，报大小/文件数/mtime。 */
        @JavascriptInterface
        public String getWebViewStorageInfo() {
            try {
                JSONObject out = new JSONObject();
                File dataDir = new File(getApplicationInfo().dataDir);
                File webview = new File(dataDir, "app_webview");
                out.put("dataDir", dataDir.getAbsolutePath());
                out.put("webviewPath", webview.getAbsolutePath());
                out.put("webviewExists", webview.isDirectory());
                out.put("defaultExists", new File(webview, "Default").isDirectory());
                JSONArray children = new JSONArray();
                File[] top = webview.listFiles();
                if (top != null) {
                    for (File f : top) {
                        JSONObject o = new JSONObject();
                        o.put("name", f.getName());
                        o.put("isDir", f.isDirectory());
                        o.put("size", f.isDirectory() ? dirSize(f) : f.length());
                        o.put("mtime", f.lastModified());
                        children.put(o);
                    }
                }
                out.put("webviewChildren", children);
                JSONArray dirs = new JSONArray();
                collectIndexedDbDirs(webview, webview, dirs, 0);
                out.put("indexedDbDirs", dirs);
                out.put("originCount", dirs.length());
                out.put("indexedDbExists", dirs.length() > 0);
                JSONArray backups = new JSONArray();
                File[] bfs = internalAutoDir().listFiles();
                if (bfs != null) {
                    for (File f : bfs) {
                        JSONObject o = new JSONObject();
                        o.put("name", f.getName());
                        o.put("size", f.length());
                        o.put("mtime", f.lastModified());
                        backups.put(o);
                    }
                }
                out.put("autoBackups", backups);
                out.put("filesDir", getFilesDir().getAbsolutePath());
                return out.toString();
            } catch (Throwable t) {
                return "err:" + t.getClass().getSimpleName();
            }
        }

        private void collectIndexedDbDirs(File dir, File base, JSONArray out, int depth) {
            if (dir == null || depth > 8) return;
            File[] files = dir.listFiles();
            if (files == null) return;
            for (File f : files) {
                if (!f.isDirectory()) continue;
                String name = f.getName();
                boolean hit = "IndexedDB".equals(name) || name.endsWith(".indexeddb.leveldb");
                if (hit) {
                    try {
                        JSONObject o = new JSONObject();
                        o.put("name", name);
                        o.put("path", f.getAbsolutePath());
                        o.put("relative", f.getAbsolutePath().substring(base.getAbsolutePath().length()));
                        o.put("size", dirSize(f));
                        o.put("fileCount", dirFileCount(f));
                        o.put("latestMtime", latestMtime(f));
                        JSONArray fsjson = new JSONArray();
                        File[] fs = f.listFiles();
                        if (fs != null) {
                            for (File x : fs) {
                                if (!x.isFile()) continue;
                                JSONObject xo = new JSONObject();
                                xo.put("name", x.getName());
                                xo.put("size", x.length());
                                xo.put("mtime", x.lastModified());
                                fsjson.put(xo);
                            }
                        }
                        o.put("files", fsjson);
                        out.put(o);
                    } catch (Throwable ignored) {
                    }
                }
                collectIndexedDbDirs(f, base, out, depth + 1);
            }
        }

        private long dirSize(File dir) {
            long total = 0;
            File[] files = dir.listFiles();
            if (files == null) return 0;
            for (File f : files) total += f.isDirectory() ? dirSize(f) : f.length();
            return total;
        }

        private int dirFileCount(File dir) {
            int count = 0;
            File[] files = dir.listFiles();
            if (files == null) return 0;
            for (File f : files) count += f.isDirectory() ? dirFileCount(f) : 1;
            return count;
        }

        private long latestMtime(File dir) {
            long latest = dir.lastModified();
            File[] files = dir.listFiles();
            if (files == null) return latest;
            for (File f : files) {
                long m = f.isDirectory() ? latestMtime(f) : f.lastModified();
                if (m > latest) latest = m;
            }
            return latest;
        }

        /** 追加诊断日志到内部 getFilesDir()/diag.log，超过 200KB 轮转。 */
        @JavascriptInterface
        public String appendDiagLog(String text) {
            if (text == null || text.isEmpty()) return "ok";
            try {
                File f = new File(getFilesDir(), "diag.log");
                if (f.length() > DIAG_MAX_BYTES) {
                    File old = new File(getFilesDir(), "diag.log.1");
                    if (old.exists()) old.delete();
                    f.renameTo(old);
                    f = new File(getFilesDir(), "diag.log");
                }
                FileOutputStream out = new FileOutputStream(f, true);
                out.write(text.getBytes("UTF-8"));
                out.flush();
                out.close();
                return "ok:" + f.getAbsolutePath();
            } catch (Throwable t) {
                return "err:" + t.getClass().getSimpleName();
            }
        }

        /** 原生自测：静默写/读/列/删一个探针备份，返回 JSON 步骤。 */
        @JavascriptInterface
        public String selfTestAutoBackup() {
            JSONObject out = new JSONObject();
            String probe = autoFileName("auto-backup-selftest.migration.json");
            try {
                String payload = "{\"probe\":\"" + System.currentTimeMillis() + "\"}";
                String saved = saveAutoBackup(probe, Base64.encodeToString(payload.getBytes("UTF-8"), Base64.NO_WRAP));
                out.put("save", saved);
                out.put("probe", probe);
                String read = readAutoBackup(probe);
                out.put("readMatches", payload.equals(read));
                String listed = listAutoBackups();
                out.put("listed", listed.contains(probe));
                String deleted = deleteAutoBackup(probe);
                out.put("delete", deleted);
            } catch (Throwable t) {
                try {
                    out.put("error", t.getClass().getSimpleName() + ":" + t.getMessage());
                } catch (Throwable ignored) {
                }
            }
            return out.toString();
        }

        /** 每次启动静默写 auto/diag-storage.json（版本/时间/存储诊断/selfTest），不阻塞 UI。 */
        public void runStartupSelfTestOnce() {
            try {
                final String version = getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
                new Thread(new Runnable() {
                    @Override
                    public void run() {
                        try {
                            String selfTest = selfTestAutoBackup();
                            String storage = getWebViewStorageInfo();
                            JSONObject doc = new JSONObject();
                            doc.put("version", version == null ? "" : version);
                            doc.put("date", new java.util.Date().toString());
                            doc.put("selfTest", selfTest);
                            doc.put("storage", storage);
                            saveDiagnosticFile("diag-storage.json", doc.toString());
                            appendDiagLog("[auto-selftest] v" + version + " " + new java.util.Date() + " " + selfTest + "\n");
                            appendDiagLog("[storage-diag] v" + version + " " + new java.util.Date() + " " + storage + "\n");
                        } catch (Throwable ignored) {
                        }
                    }
                }, "auto-backup-diag").start();
            } catch (Throwable ignored) {
            }
        }

        private File internalAutoDir() {
            File dir = new File(getFilesDir(), "auto-backups");
            if (!dir.exists()) dir.mkdirs();
            return dir;
        }

        private String autoFileName(String fileName) {
            String safeName = sanitizeFileName(fileName);
            if (!safeName.startsWith("auto-backup-")) safeName = "auto-backup-" + safeName;
            if (!safeName.endsWith(".json.gz")) {
                if (safeName.endsWith(".json")) safeName = safeName.substring(0, safeName.length() - 5) + ".json.gz";
                else safeName = safeName + ".json.gz";
            }
            return safeName;
        }

        private byte[] gzip(byte[] data) throws IOException {
            java.io.ByteArrayOutputStream bos = new java.io.ByteArrayOutputStream();
            GZIPOutputStream gz = new GZIPOutputStream(bos);
            gz.write(data);
            gz.close();
            return bos.toByteArray();
        }

        private byte[] readAll(File f) throws IOException {
            java.io.FileInputStream in = new java.io.FileInputStream(f);
            try {
                java.io.ByteArrayOutputStream bos = new java.io.ByteArrayOutputStream();
                byte[] buf = new byte[8192];
                int n;
                while ((n = in.read(buf)) > 0) bos.write(buf, 0, n);
                return bos.toByteArray();
            } finally {
                try { in.close(); } catch (IOException ignored) {}
            }
        }

        private String readInternalText(String name) {
            try {
                File f = new File(getFilesDir(), name);
                if (!f.isFile()) return "err:文件不存在";
                return new String(readAll(f), "UTF-8");
            } catch (Throwable t) {
                return "err:" + t.getClass().getSimpleName();
            }
        }

        private List<AutoEntry> autoEntries() {
            List<AutoEntry> list = new ArrayList<>();
            File[] files = internalAutoDir().listFiles();
            if (files == null) return list;
            for (File f : files) {
                if (!f.isFile() || !f.getName().startsWith("auto-backup-")) continue;
                list.add(new AutoEntry(f.getName(), f.length(), f.lastModified(), f.getAbsolutePath(), null));
            }
            Collections.sort(list, new Comparator<AutoEntry>() {
                @Override
                public int compare(AutoEntry a, AutoEntry b) {
                    return Long.compare(b.mtime, a.mtime);
                }
            });
            return list;
        }

        private class AutoEntry {
            final String name;
            final long size;
            final long mtime;
            final String path;
            final Uri uri;
            AutoEntry(String name, long size, long mtime, String path, Uri uri) {
                this.name = name;
                this.size = size;
                this.mtime = mtime;
                this.path = path;
                this.uri = uri;
            }
        }


        /** 0.11.0 M1：把 SQLite 异步桥同时暴露到旧 MomoBridge 名（data 层默认 transport 兼容）。 */
        @JavascriptInterface
        public String sqliteCall(String reqJson) {
            MomoSqliteBridge bridge = sqliteBridge;
            if (bridge == null) {
                return "{\"ok\":false,\"code\":\"E_UNSUPPORTED\",\"message\":\"SQLite bridge not ready\"}";
            }
            try {
                return bridge.sqliteCall(reqJson);
            } catch (Throwable t) {
                return "{\"ok\":false,\"code\":\"E_IO\",\"message\":\"bridge error\"}";
            }
        }

        @JavascriptInterface
        public String sqliteCancel(String requestId) {
            MomoSqliteBridge bridge = sqliteBridge;
            if (bridge == null) return "{\"ok\":false}";
            try {
                return bridge.sqliteCancel(requestId);
            } catch (Throwable t) {
                return "{\"ok\":false}";
            }
        }

        @JavascriptInterface
        public String sqliteBridgeInfo() {
            MomoSqliteBridge bridge = sqliteBridge;
            return bridge == null ? "{\"available\":false}" : bridge.sqliteBridgeInfo();
        }
    }

    /** 文件名净化：去掉路径分隔符/非法字符，限制长度 */
    private static String sanitizeFileName(String raw) {
        String name = raw.trim().replaceAll("[\\\\/:*?\"<>|\\r\\n\\t]", "_");
        name = name.replaceAll("^[. ]+", "");
        if (name.isEmpty()) name = "backup.bin";
        if (name.length() > 96) {
            int dot = name.lastIndexOf('.');
            if (dot > 0 && name.length() - dot <= 16) {
                name = name.substring(0, 96 - (name.length() - dot)) + name.substring(dot);
            } else {
                name = name.substring(0, 96);
            }
        }
        return name;
    }

    /** API 29+：MediaStore.Downloads + RELATIVE_PATH + IS_PENDING（无需存储权限） */
    private String saveViaMediaStore(String fileName, String mime, byte[] data) {
        ContentResolver resolver = getContentResolver();
        Uri collection = downloadsCollection();
        String finalName = uniqueNameInDownloads(fileName);

        ContentValues values = new ContentValues();
        values.put(MediaStore.MediaColumns.DISPLAY_NAME, finalName);
        values.put(MediaStore.MediaColumns.MIME_TYPE, mime);
        // RELATIVE_PATH / IS_PENDING 是 API 29 的列，用字符串列名避免在 API 23 编译桩上引用常量
        values.put("relative_path", Environment.DIRECTORY_DOWNLOADS + "/" + SAVE_DIR_NAME);
        values.put("is_pending", 1);

        Uri item = resolver.insert(collection, values);
        if (item == null) return "err:无法创建下载文件（MediaStore 返回空）";

        OutputStream out = null;
        try {
            out = resolver.openOutputStream(item);
            if (out == null) {
                resolver.delete(item, null, null);
                return "err:无法写入下载文件";
            }
            out.write(data);
            out.flush();
        } catch (IOException e) {
            try {
                resolver.delete(item, null, null);
            } catch (Throwable ignored) {
            }
            return "err:写入失败:" + e.getClass().getSimpleName();
        } finally {
            if (out != null) {
                try {
                    out.close();
                } catch (IOException ignored) {
                }
            }
        }

        ContentValues done = new ContentValues();
        done.put("is_pending", 0);
        /*
         * 2026-12-09 审计修复：原来忽略 update 返回值。
         * 若提交失败，MediaStore 会把文件名保留为 `.pending-<ts>-<name>`，
         * 用户看到的就是一堆 .pending-xxx-boot-diag.json 垃圾文件。
         * 现在：提交失败则删除该条记录并返回错误，不留下半成品。
         */
        int updated = resolver.update(item, done, null, null);
        if (updated <= 0) {
            try {
                resolver.delete(item, null, null);
            } catch (Throwable ignored) {
            }
            return "err:文件提交失败（is_pending 未清除），已回滚";
        }
        return "ok:" + publicFilePath(finalName);
    }

    /** MediaStore.Downloads.EXTERNAL_CONTENT_URI（API 29 才有的类，用反射避免编译期依赖） */
    private Uri downloadsCollection() {
        try {
            Class<?> cls = Class.forName("android.provider.MediaStore$Downloads");
            Field field = cls.getField("EXTERNAL_CONTENT_URI");
            Object value = field.get(null);
            if (value instanceof Uri) return (Uri) value;
        } catch (Throwable ignored) {
        }
        // 兜底：Downloads 的 MediaStore 集合 uri 就是 content://media/external/downloads
        return Uri.parse("content://media/external/downloads");
    }

    /** API 24–28：公共 Downloads 目录直接写文件 + 运行时存储权限 */
    @SuppressWarnings("deprecation")
    private String saveViaPublicDir(String fileName, byte[] data) {
        if (checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE)
                != PackageManager.PERMISSION_GRANTED) {
            // 权限申请必须在主线程；返回 err 让 JS 提示用户并在授权后重试
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    if (Build.VERSION.SDK_INT < 29) {
                        requestPermissions(
                                new String[]{Manifest.permission.WRITE_EXTERNAL_STORAGE},
                                REQ_WRITE_STORAGE);
                    }
                }
            });
            return "err:需要存储权限，请在系统弹窗中允许后重试";
        }
        File dir = new File(
                Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS),
                SAVE_DIR_NAME);
        if (!dir.exists() && !dir.mkdirs()) {
            return "err:无法创建下载目录（请检查存储权限）";
        }
        File target = new File(dir, uniqueNameInDir(dir, fileName));
        FileOutputStream out = null;
        try {
            out = new FileOutputStream(target);
            out.write(data);
            out.flush();
        } catch (IOException e) {
            return "err:写入失败:" + e.getClass().getSimpleName();
        } finally {
            if (out != null) {
                try {
                    out.close();
                } catch (IOException ignored) {
                }
            }
        }
        return "ok:" + target.getAbsolutePath();
    }

    /** 用户可见路径（API 29+ MediaStore 的 RELATIVE_PATH 最终也落在这里） */
    @SuppressWarnings("deprecation")
    private String publicFilePath(String fileName) {
        File dir = new File(
                Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS),
                SAVE_DIR_NAME);
        return new File(dir, fileName).getAbsolutePath();
    }

    private String uniqueNameInDownloads(String fileName) {
        File dir = new File(
                Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS),
                SAVE_DIR_NAME);
        return uniqueNameInDir(dir, fileName);
    }

    /** 重名加 (1)(2)… 后缀（1000 次上限防死循环） */
    private static String uniqueNameInDir(File dir, String fileName) {
        String base = fileName;
        String ext = "";
        int dot = fileName.lastIndexOf('.');
        if (dot > 0 && fileName.length() - dot <= 16) {
            base = fileName.substring(0, dot);
            ext = fileName.substring(dot);
        }
        File candidate = new File(dir, fileName);
        int index = 0;
        while (candidate.exists() && index < 1000) {
            index++;
            candidate = new File(dir, base + "(" + index + ")" + ext);
        }
        return candidate.getName();
    }

    // =====================================================================
    // 文件选择回传
    // =====================================================================

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == REQ_FILE_CHOOSER) {
            ValueCallback<Uri[]> callback = filePathCallback;
            filePathCallback = null;
            if (callback == null) {
                super.onActivityResult(requestCode, resultCode, data);
                return;
            }
            Uri[] results = null;
            if (resultCode == RESULT_OK && data != null) {
                ClipData clip = data.getClipData();
                if (clip != null && clip.getItemCount() > 0) {
                    ArrayList<Uri> uris = new ArrayList<Uri>();
                    for (int i = 0; i < clip.getItemCount(); i++) {
                        Uri uri = clip.getItemAt(i).getUri();
                        if (uri != null) uris.add(uri);
                    }
                    if (!uris.isEmpty()) results = uris.toArray(new Uri[0]);
                } else if (data.getData() != null) {
                    results = new Uri[]{data.getData()};
                }
            }
            try {
                callback.onReceiveValue(results);
            } catch (Throwable ignored) {
            }
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        // 授权结果不影响壳状态：JS 在 err 回调后自行重试 saveBase64File 即可
        if (requestCode == REQ_WRITE_STORAGE) return;
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
    }

    // =====================================================================
    // AI 生成内容原生直连桥（task-72）—— 独立于 MomoApi
    //
    // JS: window.AiApi.request(requestId, method, url, headersJson, body)
    //     回调 window.__aiApiCallback(requestId, resultJson)
    //     window.AiApi.addHost(host, requestId) → 原生确认对话框 → window.__aiApiHostResult(requestId, "ok"|"denied"|"invalid")
    //
    // 安全：
    // - 仅 https；host 必须在原生 allowlist（默认 api.deepseek.com + 用户确认添加的 host）；
    // - 不跟随重定向；60s 超时；8MB 响应上限；
    // - **不打印/不落盘 Authorization**；SharedPreferences 只存 host 名单，不存 Key。
    // =====================================================================

    private class AiApiBridge {

        @JavascriptInterface
        public String isNativeApp() {
            return "ai-apk";
        }

        @JavascriptInterface
        public String allowedHosts() {
            return new JSONArray(allowedAiHosts()).toString();
        }

        /**
         * 请求添加自定义 AI host：必须经用户原生确认（防注入页面静默扩大白名单）。
         * 结果通过 window.__aiApiHostResult(requestId, "ok"|"denied"|"invalid") 回调。
         */
        @JavascriptInterface
        public void addHost(final String rawHost, final String requestId) {
            if (requestId == null || requestId.isEmpty()) return;
            final String host = normalizeAiHost(rawHost);
            if (host == null) {
                postHostResult(requestId, "invalid");
                return;
            }
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    try {
                        new AlertDialog.Builder(MainActivity.this)
                                .setTitle("允许 AI 服务地址？")
                                .setMessage("即将允许连接 https://" + host + "\n\n"
                                        + "仅在你信任该服务时添加；它会收到你输入的单词内容与 API Key。")
                                .setNegativeButton("取消", new android.content.DialogInterface.OnClickListener() {
                                    @Override
                                    public void onClick(android.content.DialogInterface dialog, int which) {
                                        postHostResult(requestId, "denied");
                                    }
                                })
                                .setPositiveButton("允许", new android.content.DialogInterface.OnClickListener() {
                                    @Override
                                    public void onClick(android.content.DialogInterface dialog, int which) {
                                        addAllowedAiHost(host);
                                        postHostResult(requestId, "ok");
                                    }
                                })
                                .setOnCancelListener(new android.content.DialogInterface.OnCancelListener() {
                                    @Override
                                    public void onCancel(android.content.DialogInterface dialog) {
                                        postHostResult(requestId, "denied");
                                    }
                                })
                                .show();
                    } catch (Throwable t) {
                        postHostResult(requestId, "invalid");
                    }
                }
            });
        }

        @JavascriptInterface
        public void request(final String requestId, final String method,
                            final String url, final String headersJson, final String body) {
            if (requestId == null || requestId.isEmpty()) return;
            final String verb = method == null ? "POST" : method.trim().toUpperCase(Locale.US);
            if (!"POST".equals(verb)) {
                postAiResult(requestId, aiErrorResult("AI 只允许 POST"));
                return;
            }
            URL parsed;
            try {
                parsed = new URL(url == null ? "" : url);
            } catch (Exception e) {
                postAiResult(requestId, aiErrorResult("URL 无效"));
                return;
            }
            if (!"https".equalsIgnoreCase(parsed.getProtocol()) || parsed.getUserInfo() != null) {
                postAiResult(requestId, aiErrorResult("只允许 https 且不带 userinfo"));
                return;
            }
            int port = parsed.getPort();
            if (port != -1 && port != 443) {
                postAiResult(requestId, aiErrorResult("只允许 443 端口"));
                return;
            }
            if (!isAllowedAiHost(parsed.getHost())) {
                postAiResult(requestId, aiErrorResult("host 不在白名单（请先在设置中确认添加）"));
                return;
            }
            final String target = url;
            Future<?> future = aiExecutor.submit(new Runnable() {
                @Override
                public void run() {
                    executeAiRequest(requestId, target, headersJson, body);
                }
            });
            aiFutures.put(requestId, future);
        }

        @JavascriptInterface
        public void cancel(String requestId) {
            if (requestId == null) return;
            Future<?> future = aiFutures.remove(requestId);
            if (future != null) future.cancel(true);
            HttpURLConnection conn = aiConnections.remove(requestId);
            if (conn != null) {
                try {
                    conn.disconnect();
                } catch (Throwable ignored) {
                }
            }
        }
    }

    private SharedPreferences aiPrefs() {
        return getSharedPreferences(AI_PREFS, MODE_PRIVATE);
    }

    private Set<String> allowedAiHosts() {
        Set<String> hosts = new HashSet<String>();
        hosts.add(AI_DEFAULT_HOST);
        Set<String> stored = aiPrefs().getStringSet(AI_HOSTS_KEY, null);
        if (stored != null) {
            for (String h : stored) {
                if (h != null && !h.isEmpty()) hosts.add(h.toLowerCase(Locale.US));
            }
        }
        return hosts;
    }

    private boolean isAllowedAiHost(String host) {
        if (host == null) return false;
        return allowedAiHosts().contains(host.toLowerCase(Locale.US));
    }

    private void addAllowedAiHost(String host) {
        Set<String> next = new HashSet<String>(allowedAiHosts());
        next.add(host.toLowerCase(Locale.US));
        aiPrefs().edit().putStringSet(AI_HOSTS_KEY, next).apply();
    }

    /** 合法 host：域名（含点）、无协议/路径/端口、非 localhost/私网字面量 */
    private static String normalizeAiHost(String raw) {
        if (raw == null) return null;
        String host = raw.trim().toLowerCase(Locale.US);
        if (host.startsWith("http://") || host.startsWith("https://") || host.contains("/")) return null;
        if (host.endsWith(".")) host = host.substring(0, host.length() - 1);
        if (host.isEmpty() || host.length() > 253 || !host.contains(".")) return null;
        if (!host.matches("[a-z0-9.-]+")) return null;
        if (host.equals("localhost") || host.endsWith(".localhost")) return null;
        if (host.matches("^(\\d{1,3}\\.){3}\\d{1,3}$")) return null; // 拒绝裸 IP（含私网）
        return host;
    }

    private void executeAiRequest(String requestId, String rawUrl, String headersJson, String body) {
        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) new URL(rawUrl).openConnection();
            conn.setConnectTimeout(AI_TIMEOUT_MS);
            conn.setReadTimeout(AI_TIMEOUT_MS);
            conn.setInstanceFollowRedirects(false);
            conn.setRequestMethod("POST");
            conn.setRequestProperty("Accept", "application/json");
            if (headersJson != null && !headersJson.isEmpty()) {
                JSONObject headers = new JSONObject(headersJson);
                java.util.Iterator<String> keys = headers.keys();
                while (keys.hasNext()) {
                    String key = keys.next();
                    if (key == null) continue;
                    String lower = key.toLowerCase(Locale.US);
                    if ("host".equals(lower) || "content-length".equals(lower) || "connection".equals(lower)) continue;
                    String value = headers.optString(key, null);
                    if (value != null) conn.setRequestProperty(key, value);
                }
            }
            conn.setDoOutput(true);
            byte[] payload = body == null ? new byte[0] : body.getBytes("UTF-8");
            if (payload.length > 0) {
                OutputStream out = conn.getOutputStream();
                try {
                    out.write(payload);
                    out.flush();
                } finally {
                    try {
                        out.close();
                    } catch (IOException ignored) {
                    }
                }
            }
            aiConnections.put(requestId, conn);
            int status = conn.getResponseCode();
            InputStream in = status >= 400 ? conn.getErrorStream() : conn.getInputStream();
            String text = readText(in, AI_MAX_RESPONSE_BYTES);
            JSONObject result = new JSONObject();
            result.put("ok", true);
            result.put("status", status);
            result.put("body", text);
            postAiResult(requestId, result.toString());
        } catch (Exception e) {
            postAiResult(requestId, aiErrorResult(e.getClass().getSimpleName()
                    + (e.getMessage() == null ? "" : ": " + e.getMessage())));
        } finally {
            aiConnections.remove(requestId);
            aiFutures.remove(requestId);
            if (conn != null) {
                try {
                    conn.disconnect();
                } catch (Throwable ignored) {
                }
            }
        }
    }

    private static String aiErrorResult(String message) {
        try {
            JSONObject obj = new JSONObject();
            obj.put("ok", false);
            obj.put("error", message == null ? "unknown error" : message);
            return obj.toString();
        } catch (Exception e) {
            return "{\"ok\":false,\"error\":\"unknown error\"}";
        }
    }

    private void postHostResult(final String requestId, final String result) {
        final WebView view = webView;
        if (view == null) return;
        view.post(new Runnable() {
            @Override
            public void run() {
                try {
                    String js = "window.__aiApiHostResult(" + JSONObject.quote(requestId)
                            + "," + JSONObject.quote(result) + ")";
                    view.evaluateJavascript(js, null);
                } catch (Throwable ignored) {
                }
            }
        });
    }

    // =====================================================================
    // 墨墨 API 原生直连桥（task-37）
    //
    // WebView 内 fetch 会被 open.maimemo.com 的 CORS 拦截（响应无 ACAO 头），
    // 因此由原生层代发 HTTP：JS 调 window.MomoApi.request(requestId, method, url,
    // headersJson, body)，完成后回调 window.__momoApiCallback(requestId, resultJson)。
    //
    // 安全边界：
    // - 只允许 https://open.maimemo.com（host 白名单），防止被注入页面利用发任意请求；
    // - 只允许 GET/POST；不跟随重定向（避免跳转到非白名单 host）；
    // - 20s 连接/读取超时；响应体上限 8MB；异常/超时回调 ok:false，不抛 JS；
    // - 网络 IO 在后台线程池执行；**不打印/不落盘请求头**（避免 Authorization 泄漏）。
    // =====================================================================

    private class MomoApiBridge {

        @JavascriptInterface
        public String isNativeApp() {
            return "momo-apk";
        }

        /**
         * 异步发起请求；完成后通过 window.__momoApiCallback(requestId, json) 回调。
         * 任何错误都以 {"ok":false,"error":...} 返回，绝不抛出到 JS。
         */
        @JavascriptInterface
        public void request(final String requestId, final String method,
                            final String url, final String headersJson, final String body) {
            if (requestId == null || requestId.isEmpty()) return;
            final String verb = method == null ? "GET" : method.trim().toUpperCase();
            if (!"GET".equals(verb) && !"POST".equals(verb)) {
                postResult(requestId, errorResult("只允许 GET/POST"));
                return;
            }
            if (!isAllowedMomoUrl(url)) {
                postResult(requestId, errorResult("URL 不在白名单（仅 https://open.maimemo.com）"));
                return;
            }
            Future<?> future = apiExecutor.submit(new Runnable() {
                @Override
                public void run() {
                    executeRequest(requestId, verb, url, headersJson, body);
                }
            });
            apiFutures.put(requestId, future);
        }

        /** 页面卸载/放弃时取消（可选） */
        @JavascriptInterface
        public void cancel(String requestId) {
            if (requestId == null) return;
            Future<?> future = apiFutures.remove(requestId);
            if (future != null) future.cancel(true);
            HttpURLConnection conn = apiConnections.remove(requestId);
            if (conn != null) {
                try {
                    conn.disconnect();
                } catch (Throwable ignored) {
                }
            }
        }
    }

    /** 白名单：仅 https + host 精确等于 open.maimemo.com */
    private static boolean isAllowedMomoUrl(String rawUrl) {
        if (rawUrl == null) return false;
        try {
            URL u = new URL(rawUrl);
            boolean https = "https".equalsIgnoreCase(u.getProtocol());
            boolean hostOk = "open.maimemo.com".equalsIgnoreCase(u.getHost());
            boolean portOk = u.getPort() == -1 || u.getPort() == 443; // -1 = 默认 443
            return https && hostOk && portOk;
        } catch (Exception e) {
            return false;
        }
    }

    /** 在后台线程执行 HTTP（HttpURLConnection），完成后回主线程 evaluateJavascript */
    private void executeRequest(String requestId, String method, String rawUrl,
                                String headersJson, String body) {
        HttpURLConnection conn = null;
        try {
            URL u = new URL(rawUrl);
            conn = (HttpURLConnection) u.openConnection();
            conn.setConnectTimeout(20000);
            conn.setReadTimeout(20000);
            conn.setInstanceFollowRedirects(false);   // 不跟随重定向（白名单绕过防护）
            conn.setRequestMethod(method);
            conn.setRequestProperty("Accept", "application/json");

            if (headersJson != null && !headersJson.isEmpty()) {
                JSONObject headers = new JSONObject(headersJson);
                Iterator<String> keys = headers.keys();
                while (keys.hasNext()) {
                    String key = keys.next();
                    if (key == null) continue;
                    String lower = key.toLowerCase();
                    // 这些头由系统/连接管理，禁止覆盖
                    if ("host".equals(lower) || "content-length".equals(lower)
                            || "connection".equals(lower)) {
                        continue;
                    }
                    String value = headers.optString(key, null);
                    if (value != null) conn.setRequestProperty(key, value);
                }
            }

            if ("POST".equals(method)) {
                conn.setDoOutput(true);
                byte[] payload = body == null ? new byte[0] : body.getBytes("UTF-8");
                if (payload.length > 0) {
                    OutputStream out = conn.getOutputStream();
                    try {
                        out.write(payload);
                        out.flush();
                    } finally {
                        try {
                            out.close();
                        } catch (IOException ignored) {
                        }
                    }
                }
            }

            apiConnections.put(requestId, conn);
            int status = conn.getResponseCode();
            InputStream in = status >= 400 ? conn.getErrorStream() : conn.getInputStream();
            String text = readText(in, 8 * 1024 * 1024);

            JSONObject result = new JSONObject();
            result.put("ok", true);
            result.put("status", status);
            result.put("body", text);
            postResult(requestId, result.toString());
        } catch (Exception e) {
            // 不回传请求头，避免 Authorization 出现在错误信息里
            postResult(requestId, errorResult(e.getClass().getSimpleName()
                    + (e.getMessage() == null ? "" : ": " + e.getMessage())));
        } finally {
            apiConnections.remove(requestId);
            apiFutures.remove(requestId);
            if (conn != null) {
                try {
                    conn.disconnect();
                } catch (Throwable ignored) {
                }
            }
        }
    }

    private static String readText(InputStream in, int maxBytes) throws IOException {
        if (in == null) return "";
        BufferedReader reader = null;
        try {
            reader = new BufferedReader(new InputStreamReader(in, "UTF-8"));
            StringBuilder sb = new StringBuilder();
            char[] buf = new char[4096];
            int n;
            while ((n = reader.read(buf)) != -1) {
                sb.append(buf, 0, n);
                if (sb.length() > maxBytes) break; // 防御超大响应
            }
            return sb.toString();
        } finally {
            if (reader != null) {
                try {
                    reader.close();
                } catch (IOException ignored) {
                }
            }
        }
    }

    private static String errorResult(String message) {
        try {
            JSONObject obj = new JSONObject();
            obj.put("ok", false);
            obj.put("error", message == null ? "unknown error" : message);
            return obj.toString();
        } catch (Exception e) {
            return "{\"ok\":false,\"error\":\"unknown error\"}";
        }
    }

    /** 回主线程调用 window.__momoApiCallback(requestId, resultJson) */
    /** AiApi 原生桥回调（task-117：必须调用 __aiApiCallback，不能复用 MomoApi 的 __momoApiCallback） */
    private void postAiResult(final String requestId, final String resultJson) {
        final WebView view = webView;
        if (view == null) return;
        view.post(new Runnable() {
            @Override
            public void run() {
                try {
                    String js = "window.__aiApiCallback(" + JSONObject.quote(requestId)
                            + "," + JSONObject.quote(resultJson) + ")";
                    view.evaluateJavascript(js, null);
                } catch (Throwable ignored) {
                }
            }
        });
    }

    private void postResult(final String requestId, final String resultJson) {
        final WebView view = webView;
        if (view == null) return;
        view.post(new Runnable() {
            @Override
            public void run() {
                try {
                    String js = "window.__momoApiCallback(" + JSONObject.quote(requestId)
                            + "," + JSONObject.quote(resultJson) + ")";
                    view.evaluateJavascript(js, null);
                } catch (Throwable ignored) {
                }
            }
        });
    }

    // =====================================================================
    // assets → https://appassets.local 映射（原有逻辑，保持不变）
    // =====================================================================

    /** 把 https://appassets.local/<path> 映射到 assets/pwa/<path> */
    private WebResourceResponse serveFromAssets(Uri uri) {
        String path = uri.getPath();
        if (path == null || path.isEmpty() || "/".equals(path)) {
            path = "/index.html";
        }
        String assetPath = ASSET_ROOT + path.substring(1);
        // 目录形式回退到 index.html（HashRouter 下一般用不到，防御式处理）
        if (assetPath.endsWith("/")) {
            assetPath = assetPath + "index.html";
        }
        try {
            InputStream stream = getAssets().open(assetPath);
            Map<String, String> headers = new HashMap<String, String>();
            headers.put("Cache-Control", "no-cache");
            return new WebResourceResponse(mimeOf(assetPath), encodingOf(assetPath), 200, "OK", headers, stream);
        } catch (IOException e) {
            // 单页应用回退：无扩展名的路径交给 index.html（HashRouter 本不需要，防御 WebView 差异）
            if (assetPath.indexOf('.') < 0) {
                try {
                    Map<String, String> fallbackHeaders = new HashMap<String, String>();
                    fallbackHeaders.put("Cache-Control", "no-cache");
                    return new WebResourceResponse("text/html", "utf-8", 200, "OK", fallbackHeaders,
                            getAssets().open(ASSET_ROOT + "index.html"));
                } catch (IOException ignored) {
                }
            }
            return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found", null,
                    new ByteArrayInputStream("404 Not Found".getBytes()));
        }
    }

    private static String mimeOf(String path) {
        String p = path.toLowerCase();
        if (p.endsWith(".html") || p.endsWith(".htm")) return "text/html";
        if (p.endsWith(".js") || p.endsWith(".mjs")) return "text/javascript";
        if (p.endsWith(".css")) return "text/css";
        if (p.endsWith(".json")) return "application/json";
        if (p.endsWith(".webmanifest")) return "application/manifest+json";
        if (p.endsWith(".svg")) return "image/svg+xml";
        if (p.endsWith(".png")) return "image/png";
        if (p.endsWith(".jpg") || p.endsWith(".jpeg")) return "image/jpeg";
        if (p.endsWith(".webp")) return "image/webp";
        if (p.endsWith(".woff2")) return "font/woff2";
        if (p.endsWith(".woff")) return "font/woff";
        if (p.endsWith(".ttf")) return "font/ttf";
        if (p.endsWith(".mp3")) return "audio/mpeg";
        if (p.endsWith(".txt")) return "text/plain";
        return "application/octet-stream";
    }

    private static String encodingOf(String path) {
        String mime = mimeOf(path);
        if (mime.startsWith("text/") || "application/json".equals(mime)
                || "application/manifest+json".equals(mime) || "image/svg+xml".equals(mime)) {
            return "utf-8";
        }
        return null; // 二进制
    }

    /** task-174：APK 启动清理旧 Service Worker/缓存，只做一次 */
    private boolean swCacheChecked = false;

    /** task-172：优先把返回键交给页面（Mermaid 全屏/弹层等）；页面返回 true 表示已处理 */
    private boolean backHandling = false;

    @Override
    public void onBackPressed() {
        final WebView view = webView;
        if (view == null) {
            fallbackBack();
            return;
        }
        if (backHandling) {
            return;
        }
        backHandling = true;
        // 同步返回处理结果：'1' = 页面已处理；'0' = 交给 WebView 历史/系统返回
        final String js = "(function(){try{return (window.__mmHandleBack && window.__mmHandleBack()===true) ? '1' : '0';}catch(e){return '0';}})()";
        try {
            view.evaluateJavascript(js, value -> {
                backHandling = false;
                if ("\"1\"".equals(value) || "1".equals(value)) {
                    return;
                }
                fallbackBack();
            });
        } catch (Throwable ignored) {
            backHandling = false;
            fallbackBack();
        }
    }

    private void fallbackBack() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
        } else {
            super.onBackPressed();
        }
    }

    /**
     * 2026-12-09 审计修复：清理未完成的流式导出会话。
     *
     * 若 JS 侧调用 beginStreamFile 后崩溃/刷新/被杀，不会走 endStreamFile，
     * 那么 streams 里的 FileOutputStream 与临时文件就一直挂着（句柄泄漏）。
     * 在 onDestroy 与 WebView 重载时统一回收。
     */
    private void releaseAllStreams() {
        if (fileBridgeRef == null) return;
        fileBridgeRef.releaseStreams();
    }

    @Override
    protected void onDestroy() {
        releaseAllStreams();
        aiExecutor.shutdownNow();
        for (HttpURLConnection conn : aiConnections.values()) {
            try {
                conn.disconnect();
            } catch (Throwable ignored) {
            }
        }
        aiConnections.clear();
        aiFutures.clear();
        apiExecutor.shutdownNow();
        for (HttpURLConnection conn : apiConnections.values()) {
            try {
                conn.disconnect();
            } catch (Throwable ignored) {
            }
        }
        apiConnections.clear();
        apiFutures.clear();
        if (sqliteBridge != null) {
            sqliteBridge.close();
            sqliteBridge = null;
        }
        if (webView != null) {
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }

    /** 仅 debuggable：把 127.0.0.1:9222 转发到本进程 WebView devtools abstract socket，供无 adb 的 CDP 诊断。 */
    private void startCdpProxy() {
        try {
            final ServerSocket server = new ServerSocket(9222, 16, InetAddress.getByName("127.0.0.1"));
            Thread t = new Thread(() -> {
                while (!Thread.currentThread().isInterrupted()) {
                    try {
                        final Socket client = server.accept();
                        Thread worker = new Thread(() -> {
                            LocalSocket local = null;
                            try {
                                local = new LocalSocket();
                                local.connect(new LocalSocketAddress(
                                        "webview_devtools_remote_" + android.os.Process.myPid(),
                                        LocalSocketAddress.Namespace.ABSTRACT));
                                final LocalSocket l = local;
                                Thread up = new Thread(() -> pipe(client, l));
                                up.setDaemon(true);
                                up.start();
                                pipe(l, client);
                            } catch (Throwable ignored) {
                            } finally {
                                try { if (local != null) local.close(); } catch (Throwable ignored) { }
                                try { client.close(); } catch (Throwable ignored) { }
                            }
                        });
                        worker.setDaemon(true);
                        worker.start();
                    } catch (Throwable ignored) { }
                }
            });
            t.setDaemon(true);
            t.start();
        } catch (Throwable ignored) { }
    }

    private static void pipe(Object from, Object to) {
        try {
            InputStream in = from instanceof Socket ? ((Socket) from).getInputStream() : ((LocalSocket) from).getInputStream();
            OutputStream out = to instanceof Socket ? ((Socket) to).getOutputStream() : ((LocalSocket) to).getOutputStream();
            byte[] buf = new byte[8192];
            int n;
            while ((n = in.read(buf)) >= 0) {
                out.write(buf, 0, n);
                out.flush();
            }
        } catch (Throwable ignored) { }
    }

}
