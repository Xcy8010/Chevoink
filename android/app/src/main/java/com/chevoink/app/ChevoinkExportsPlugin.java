package com.chevoink.app;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;

import androidx.core.content.FileProvider;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;

@CapacitorPlugin(name = "ChevoinkExports")
public final class ChevoinkExportsPlugin extends Plugin {
    private static final String MIME = "application/zip";
    private final Map<String, Transfer> pending = new HashMap<>();
    private final Map<String, Uri> saved = new HashMap<>();

    private static final class Transfer {
        final File temp;
        final String name;
        final int size;
        Transfer(File temp, String name, int size) {
            this.temp = temp;
            this.name = name;
            this.size = size;
        }
    }

    private interface Operation { void run() throws Exception; }

    private void trusted(PluginCall call, Operation op) {
        getActivity().runOnUiThread(() -> {
            String url = getBridge().getWebView().getUrl();
            Uri page = url == null ? Uri.EMPTY : Uri.parse(url);
            if (!"https".equals(page.getScheme()) || !"chevoink.chevolink.com".equals(page.getHost())
                || (page.getPort() != -1 && page.getPort() != 443)) {
                call.reject("Export unavailable");
                return;
            }
            getBridge().execute(() -> {
                try { op.run(); } catch (Exception e) { call.reject("Export unavailable"); }
            });
        });
    }

    @PluginMethod
    public void begin(PluginCall call) {
        trusted(call, () -> {
            String name = call.getString("name", "");
            int size = call.getInt("size", 0);
            if (size < 4 || !name.endsWith(".zip") || name.contains("/") || name.contains("\\")
                    || name.indexOf('\0') >= 0) throw new IOException();
            String id = UUID.randomUUID().toString();
            pending.put(id, new Transfer(File.createTempFile("book-", ".part", getContext().getCacheDir()), name, size));
            JSObject result = new JSObject();
            result.put("id", id);
            call.resolve(result);
        });
    }

    @PluginMethod
    public void append(PluginCall call) {
        trusted(call, () -> {
            Transfer t = pending.get(call.getString("id"));
            int offset = call.getInt("offset", -1);
            byte[] bytes = Base64.decode(call.getString("chunk", ""), Base64.NO_WRAP);
            if (t == null || offset != t.temp.length() || bytes.length > t.size - offset
                    || (offset == 0 && (bytes.length < 4 || bytes[0] != 'P' || bytes[1] != 'K'
                    || bytes[2] != 3 || bytes[3] != 4))) throw new IOException();
            try (FileOutputStream out = new FileOutputStream(t.temp, true)) { out.write(bytes); }
            call.resolve();
        });
    }

    private static void copy(File file, OutputStream target) throws IOException {
        if (target == null) throw new IOException();
        try (OutputStream out = target; FileInputStream in = new FileInputStream(file)) {
            byte[] buffer = new byte[65536];
            int n;
            while ((n = in.read(buffer)) != -1) out.write(buffer, 0, n);
        }
    }

    @PluginMethod
    public void finish(PluginCall call) {
        trusted(call, () -> {
            Transfer t = pending.remove(call.getString("id"));
            if (t == null) throw new IOException();
            try {
                if (t.temp.length() != t.size) throw new IOException();
                JSObject result = new JSObject();
                Uri uri;
                if (Build.VERSION.SDK_INT >= 29) {
                    ContentResolver resolver = getContext().getContentResolver();
                    ContentValues fields = new ContentValues();
                    fields.put(MediaStore.MediaColumns.DISPLAY_NAME, t.name);
                    fields.put(MediaStore.MediaColumns.MIME_TYPE, MIME);
                    fields.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/Chevoink/");
                    fields.put(MediaStore.MediaColumns.IS_PENDING, 1);
                    uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, fields);
                    if (uri == null) throw new IOException();
                    try {
                        copy(t.temp, resolver.openOutputStream(uri));
                        try (Cursor cursor = resolver.query(uri, new String[]{MediaStore.MediaColumns.RELATIVE_PATH,
                                MediaStore.MediaColumns.DISPLAY_NAME}, null, null, null)) {
                            if (cursor == null || !cursor.moveToFirst()) throw new IOException();
                            result.put("path", cursor.getString(0) + cursor.getString(1));
                        }
                        fields.clear();
                        fields.put(MediaStore.MediaColumns.IS_PENDING, 0);
                        if (resolver.update(uri, fields, null, null) != 1) throw new IOException();
                    } catch (Exception e) {
                        resolver.delete(uri, null, null);
                        throw e;
                    }
                } else {
                    File dir = getContext().getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
                    if (dir == null) throw new IOException();
                    File dest = new File(dir, t.name);
                    for (int i = 1; !dest.createNewFile(); ++i)
                        dest = new File(dir, t.name.substring(0, t.name.length() - 4) + " (" + i + ").zip");
                    try {
                        copy(t.temp, new FileOutputStream(dest));
                        uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", dest);
                    } catch (Exception e) {
                        dest.delete();
                        throw e;
                    }
                    result.put("path", dest.getAbsolutePath());
                }
                String token = UUID.randomUUID().toString();
                saved.put(token, uri);
                result.put("token", token);
                call.resolve(result);
            } finally { t.temp.delete(); }
        });
    }

    @PluginMethod
    public void cancel(PluginCall call) {
        trusted(call, () -> {
            Transfer t = pending.remove(call.getString("id"));
            if (t != null) t.temp.delete();
            call.resolve();
        });
    }

    @PluginMethod
    public void open(PluginCall call) {
        trusted(call, () -> {
            Uri uri = saved.get(call.getString("token"));
            if (uri == null) throw new IOException();
            Intent intent = new Intent(Intent.ACTION_VIEW).setDataAndType(uri, MIME)
                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            getActivity().startActivity(intent);
            call.resolve();
        });
    }

    @Override
    protected void handleOnDestroy() {
        for (Transfer t : pending.values()) t.temp.delete();
        pending.clear();
        saved.clear();
        super.handleOnDestroy();
    }
}
