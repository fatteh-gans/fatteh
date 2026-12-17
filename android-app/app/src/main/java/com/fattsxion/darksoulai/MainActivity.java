package com.fattsxion.darksoulai;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.res.AssetManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.view.MotionEvent;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import androidx.webkit.WebViewAssetLoader;

import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.FilterInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public class MainActivity extends Activity {
    private static final int FILE_CHOOSER_REQUEST = 1001;
    private static final float REFRESH_DISTANCE = 160f;
    private static final String FRONTEND_BASE_URL = "https://fatteh-gans.github.io/fatteh/";
    private static final String[] FRONTEND_FILES = {
            "index.html", "video.mp4", "header-bg.jpg", "qris-dana.png"
    };
    private static final long MAX_HTML_BYTES = 2L * 1024L * 1024L;
    private static final long MAX_VIDEO_BYTES = 20L * 1024L * 1024L;
    private static final long MAX_IMAGE_BYTES = 5L * 1024L * 1024L;

    private WebView webView;
    private WebViewAssetLoader assetLoader;
    private ValueCallback<Uri[]> filePathCallback;
    private float touchStartY;
    private boolean refreshTriggered;
    private File frontendDirectory;
    private SharedPreferences updatePreferences;
    private final ExecutorService updateExecutor = Executors.newSingleThreadExecutor();
    private volatile boolean updateCheckRunning = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().setStatusBarColor(Color.rgb(8, 11, 22));
        getWindow().setNavigationBarColor(Color.rgb(8, 11, 22));

        frontendDirectory = new File(getFilesDir(), "frontend");
        if (!frontendDirectory.exists()) frontendDirectory.mkdirs();
        updatePreferences = getSharedPreferences("frontend_updates", MODE_PRIVATE);

        webView = new WebView(this);
        webView.setBackgroundColor(Color.rgb(8, 11, 22));
        setContentView(webView);

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setLoadWithOverviewMode(true);
        settings.setUseWideViewPort(true);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setSupportMultipleWindows(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);

        webView.setOnTouchListener((view, event) -> {
            switch (event.getActionMasked()) {
                case MotionEvent.ACTION_DOWN:
                    touchStartY = event.getY();
                    refreshTriggered = false;
                    break;
                case MotionEvent.ACTION_UP:
                    float pullDistance = event.getY() - touchStartY;
                    if (!refreshTriggered && webView.getScrollY() == 0
                            && pullDistance > REFRESH_DISTANCE) {
                        refreshTriggered = true;
                        webView.clearCache(false);
                        webView.reload();
                        checkForFrontendUpdates();
                    }
                    break;
                case MotionEvent.ACTION_CANCEL:
                    refreshTriggered = false;
                    break;
            }
            return false;
        });

        assetLoader = new WebViewAssetLoader.Builder()
                .addPathHandler("/assets/", new WebViewAssetLoader.AssetsPathHandler(this))
                .build();

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(
                    WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if ("appassets.androidplatform.net".equals(uri.getHost())
                        && uri.getPath() != null && uri.getPath().startsWith("/assets/")) {
                    String name = uri.getPath().substring("/assets/".length());
                    if (isAllowedFrontendFile(name)) {
                        File downloaded = new File(frontendDirectory, name);
                        if (downloaded.isFile()) {
                            try {
                                return serveFrontendFile(downloaded, name, request.getRequestHeaders());
                            } catch (IOException ignored) {
                                // Fall back to the APK copy if the cached file cannot be read.
                            }
                        }
                    }
                }
                return assetLoader.shouldInterceptRequest(uri);
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(
                    WebView view,
                    ValueCallback<Uri[]> callback,
                    FileChooserParams params) {
                if (filePathCallback != null) {
                    filePathCallback.onReceiveValue(null);
                }
                filePathCallback = callback;

                Intent intent;
                try {
                    intent = params.createIntent();
                    startActivityForResult(intent, FILE_CHOOSER_REQUEST);
                } catch (Exception error) {
                    filePathCallback = null;
                    callback.onReceiveValue(null);
                    return false;
                }
                return true;
            }
        });

        webView.loadUrl("https://appassets.androidplatform.net/assets/index.html");
        checkForFrontendUpdates();
        checkForApkUpdate();
    }


    private void checkForApkUpdate() {
        updateExecutor.execute(() -> {
            HttpURLConnection connection = null;
            try {
                URL manifestUrl = new URL("https://fatteh-gans.github.io/fatteh/apk-update.json");
                connection = (HttpURLConnection) manifestUrl.openConnection();
                connection.setConnectTimeout(10000);
                connection.setReadTimeout(10000);
                connection.setInstanceFollowRedirects(true);
                connection.setRequestProperty("Cache-Control", "no-cache");
                if (connection.getResponseCode() != HttpURLConnection.HTTP_OK) return;
                if (!"fatteh-gans.github.io".equalsIgnoreCase(connection.getURL().getHost())) return;

                StringBuilder body = new StringBuilder();
                try (InputStream input = new BufferedInputStream(connection.getInputStream())) {
                    byte[] buffer = new byte[4096];
                    int count;
                    while ((count = input.read(buffer)) != -1) {
                        body.append(new String(buffer, 0, count, java.nio.charset.StandardCharsets.UTF_8));
                        if (body.length() > 100000) return;
                    }
                }

                JSONObject release = new JSONObject(body.toString());
                if (!release.optBoolean("published", false)) return;
                int latestCode = release.optInt("versionCode", 0);
                int currentCode = getPackageManager()
                        .getPackageInfo(getPackageName(), 0).versionCode;
                String latestName = release.optString("versionName", "terbaru");
                String downloadUrl = release.optString("downloadUrl", "");
                Uri uri = Uri.parse(downloadUrl);
                if (latestCode <= currentCode || !"https".equalsIgnoreCase(uri.getScheme())
                        || !"github.com".equalsIgnoreCase(uri.getHost())) return;

                runOnUiThread(() -> {
                    if (isFinishing() || isDestroyed()) return;
                    new AlertDialog.Builder(MainActivity.this)
                            .setTitle("Pembaruan DarkSoul AI tersedia")
                            .setMessage("Versi " + latestName + " sudah tersedia. Buka halaman rilis resmi untuk mengunduh dan memasangnya?")
                            .setNegativeButton("Nanti", (dialog, which) -> dialog.dismiss())
                            .setPositiveButton("Lihat update", (dialog, which) -> {
                                Intent intent = new Intent(Intent.ACTION_VIEW, uri);
                                try {
                                    startActivity(intent);
                                } catch (Exception ignored) {
                                    // No browser available.
                                }
                            })
                            .show();
                });
            } catch (Exception error) {
                android.util.Log.d("DarkSoulUpdater", "Pemeriksaan update APK dilewati: " + error.getMessage());
            } finally {
                if (connection != null) connection.disconnect();
            }
        });
    }

    private boolean isAllowedFrontendFile(String name) {
        for (String allowed : FRONTEND_FILES) {
            if (allowed.equals(name)) return true;
        }
        return false;
    }

    private String mimeTypeFor(String name) {
        if (name.endsWith(".html")) return "text/html";
        if (name.endsWith(".mp4")) return "video/mp4";
        if (name.endsWith(".jpg") || name.endsWith(".jpeg")) return "image/jpeg";
        if (name.endsWith(".png")) return "image/png";
        return "application/octet-stream";
    }

    private WebResourceResponse serveFrontendFile(
            File file, String name, Map<String, String> requestHeaders) throws IOException {
        long fileLength = file.length();
        long start = 0;
        long end = Math.max(0, fileLength - 1);
        boolean partial = false;
        String range = requestHeaders == null ? null : requestHeaders.get("Range");

        if (range != null && range.startsWith("bytes=") && fileLength > 0) {
            try {
                String value = range.substring(6).trim();
                int dash = value.indexOf('-');
                if (dash >= 0) {
                    String first = value.substring(0, dash).trim();
                    String last = value.substring(dash + 1).trim();
                    if (first.isEmpty()) {
                        long suffix = Long.parseLong(last);
                        start = Math.max(0, fileLength - suffix);
                    } else {
                        start = Long.parseLong(first);
                    }
                    if (!last.isEmpty() && !first.isEmpty()) {
                        end = Math.min(fileLength - 1, Long.parseLong(last));
                    }
                    if (start >= 0 && start <= end && start < fileLength) partial = true;
                    else {
                        Map<String, String> headers = new HashMap<>();
                        headers.put("Content-Range", "bytes */" + fileLength);
                        return new WebResourceResponse("text/plain", "UTF-8", 416,
                                "Range Not Satisfiable", headers, null);
                    }
                }
            } catch (NumberFormatException ignored) {
                start = 0;
                end = Math.max(0, fileLength - 1);
            }
        }

        long contentLength = fileLength == 0 ? 0 : end - start + 1;
        FileInputStream input = new FileInputStream(file);
        long skipped = 0;
        while (skipped < start) {
            long count = input.skip(start - skipped);
            if (count <= 0) break;
            skipped += count;
        }
        if (skipped != start) {
            input.close();
            throw new IOException("Unable to seek cached frontend file");
        }

        InputStream bounded = new FilterInputStream(input) {
            private long remaining = contentLength;
            @Override
            public int read() throws IOException {
                if (remaining <= 0) return -1;
                int value = super.read();
                if (value != -1) remaining--;
                return value;
            }
            @Override
            public int read(byte[] buffer, int offset, int length) throws IOException {
                if (remaining <= 0) return -1;
                int count = super.read(buffer, offset, (int) Math.min(length, remaining));
                if (count > 0) remaining -= count;
                return count;
            }
        };

        Map<String, String> headers = new HashMap<>();
        headers.put("Accept-Ranges", "bytes");
        headers.put("Content-Length", String.valueOf(contentLength));
        headers.put("Cache-Control", "no-store");
        if (partial) headers.put("Content-Range",
                "bytes " + start + "-" + end + "/" + fileLength);

        return new WebResourceResponse(mimeTypeFor(name), null,
                partial ? 206 : 200, partial ? "Partial Content" : "OK", headers, bounded);
    }

    private void checkForFrontendUpdates() {
        if (updateCheckRunning) return;
        updateCheckRunning = true;
        updateExecutor.execute(() -> {
            boolean changed = false;
            for (String name : FRONTEND_FILES) {
                try {
                    changed |= downloadFrontendFile(name);
                } catch (Exception error) {
                    android.util.Log.w("DarkSoulUpdater",
                            "Frontend update skipped for " + name + ": " + error.getMessage());
                }
            }
            updateCheckRunning = false;
            if (changed && webView != null) {
                webView.post(() -> {
                    if (webView != null) webView.reload();
                });
            }
        });
    }

    private boolean downloadFrontendFile(String name) throws IOException {
        if (!isAllowedFrontendFile(name)) return false;
        File destination = new File(frontendDirectory, name);
        String etagKey = "etag_" + name;
        String modifiedKey = "modified_" + name;
        String etag = updatePreferences.getString(etagKey, null);
        long modified = updatePreferences.getLong(modifiedKey, 0L);

        URL url = new URL(FRONTEND_BASE_URL + name);
        HttpURLConnection connection = (HttpURLConnection) url.openConnection();
        connection.setConnectTimeout(10000);
        connection.setReadTimeout(20000);
        connection.setInstanceFollowRedirects(true);
        connection.setRequestMethod("GET");
        connection.setRequestProperty("User-Agent", "DarkSoulAI-Android-Updater/1.0");
        if (etag != null && destination.isFile()) {
            connection.setRequestProperty("If-None-Match", etag);
        } else if (modified > 0 && destination.isFile()) {
            connection.setIfModifiedSince(modified);
        }

        try {
            int response = connection.getResponseCode();
            String finalHost = connection.getURL().getHost();
            if (!"fatteh-gans.github.io".equalsIgnoreCase(finalHost)) {
                throw new IOException("Update host is not trusted");
            }
            if (response == HttpURLConnection.HTTP_NOT_MODIFIED && destination.isFile()) {
                return false;
            }
            if (response != HttpURLConnection.HTTP_OK) {
                throw new IOException("Server returned HTTP " + response);
            }

            long maxBytes = "index.html".equals(name) ? MAX_HTML_BYTES
                    : ("video.mp4".equals(name) ? MAX_VIDEO_BYTES : MAX_IMAGE_BYTES);
            int declaredLength = connection.getContentLength();
            if (declaredLength > maxBytes) throw new IOException("File exceeds size limit");

            File temporary = new File(frontendDirectory, name + ".download");
            long total = 0;
            try (InputStream input = new BufferedInputStream(connection.getInputStream());
                 FileOutputStream fileOutput = new FileOutputStream(temporary);
                 BufferedOutputStream output = new BufferedOutputStream(fileOutput)) {
                byte[] buffer = new byte[16 * 1024];
                int count;
                while ((count = input.read(buffer)) != -1) {
                    total += count;
                    if (total > maxBytes) throw new IOException("File exceeds size limit");
                    output.write(buffer, 0, count);
                }
                output.flush();
                fileOutput.getFD().sync();
            } catch (Exception error) {
                temporary.delete();
                throw error;
            }

            if (total == 0) {
                temporary.delete();
                throw new IOException("Empty frontend file");
            }

            File backup = new File(frontendDirectory, name + ".previous");
            if (backup.exists()) backup.delete();
            boolean hadOldFile = destination.exists();
            if (hadOldFile && !destination.renameTo(backup)) {
                temporary.delete();
                throw new IOException("Could not stage previous frontend file");
            }
            if (!temporary.renameTo(destination)) {
                if (hadOldFile) backup.renameTo(destination);
                temporary.delete();
                throw new IOException("Could not activate downloaded frontend file");
            }
            backup.delete();

            SharedPreferences.Editor editor = updatePreferences.edit();
            String newEtag = connection.getHeaderField("ETag");
            long newModified = connection.getLastModified();
            if (newEtag != null) editor.putString(etagKey, newEtag);
            if (newModified > 0) editor.putLong(modifiedKey, newModified);
            editor.apply();
            return true;
        } finally {
            connection.disconnect();
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == FILE_CHOOSER_REQUEST) {
            if (filePathCallback == null) return;
            Uri[] results = null;
            if (resultCode == RESULT_OK && data != null) {
                if (data.getClipData() != null) {
                    int count = data.getClipData().getItemCount();
                    results = new Uri[count];
                    for (int i = 0; i < count; i++) {
                        results[i] = data.getClipData().getItemAt(i).getUri();
                    }
                } else if (data.getData() != null) {
                    results = new Uri[] { data.getData() };
                }
            }
            filePathCallback.onReceiveValue(results);
            filePathCallback = null;
        }
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
            return;
        }
        new AlertDialog.Builder(this)
            .setTitle("Keluar dari DarkSoul AI?")
            .setMessage("Yakin ingin menutup aplikasi?")
            .setNegativeButton("Batal", (dialog, which) -> dialog.dismiss())
            .setPositiveButton("Keluar", (dialog, which) -> finish())
            .show();
    }

    @Override
    protected void onDestroy() {
        if (filePathCallback != null) {
            filePathCallback.onReceiveValue(null);
            filePathCallback = null;
        }
        if (webView != null) {
            webView.destroy();
            webView = null;
        }
        updateExecutor.shutdownNow();
        super.onDestroy();
    }
}
