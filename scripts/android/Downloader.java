package com.osamahasan.doom;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.io.RandomAccessFile;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.HashMap;
import java.util.Map;

/**
 * DOOM IPTV — downloads of movies and episodes into the app's own storage.
 *
 * Written for big video files from IPTV servers:
 *  - sizes are counted in long (movies are often bigger than 2 GB)
 *  - the folder is made first
 *  - redirects are followed by hand, also between http and https (IPTV servers send you to another host)
 *  - a paused or broken download goes on from where it stopped (HTTP Range); if the server ignores Range it starts over
 *  - the server may still count a connection that was just closed: a refused answer is asked again a few times
 *
 * start({ id, url, ua })  → events "dl" { id, state: 'progress'|'done'|'error', bytes, total, path, msg }
 * stop({ id })            → pause (the part already saved stays)
 * remove({ id })          → stop and delete the file
 * file({ id })            → { path, bytes } of a finished or partial file
 */
@CapacitorPlugin(name = "Downloader")
public class Downloader extends Plugin {
    private static class Job { volatile boolean stop; HttpURLConnection up; Thread t; }
    private final Map<String, Job> jobs = new HashMap<>();

    private File dir() {
        File d = getContext().getExternalFilesDir("doom");   // app storage on the device (no permission needed)
        if (d == null) d = new File(getContext().getFilesDir(), "doom");
        if (!d.exists()) d.mkdirs();
        return d;
    }
    private File fileOf(String id) { return new File(dir(), id.replaceAll("[^A-Za-z0-9._-]", "_")); }

    private void send(String id, String state, long bytes, long total, String path, String msg) {
        JSObject o = new JSObject();
        o.put("id", id); o.put("state", state); o.put("bytes", bytes); o.put("total", total);
        if (path != null) o.put("path", path);
        if (msg != null) o.put("msg", msg);
        notifyListeners("dl", o);
    }

    @PluginMethod
    public void start(PluginCall call) {
        final String id = call.getString("id"), url = call.getString("url"), ua = call.getString("ua");
        if (id == null || url == null) { call.reject("id and url needed"); return; }
        final Job job = new Job();
        synchronized (jobs) { Job old = jobs.get(id); if (old != null) kill(old); jobs.put(id, job); }
        final File f = fileOf(id);
        job.t = new Thread(() -> {
            long have = 0, total = 0;
            try {
                have = f.exists() ? f.length() : 0;
                HttpURLConnection up = null; int code = 0; String target = url;
                for (int hop = 0, tries = 0; hop < 8; hop++) {
                    if (job.stop) return;
                    up = (HttpURLConnection) new URL(target).openConnection(); job.up = up;
                    up.setInstanceFollowRedirects(false); up.setConnectTimeout(20000); up.setReadTimeout(45000);
                    up.setRequestProperty("Connection", "close");
                    up.setRequestProperty("Accept-Encoding", "identity");
                    if (ua != null) up.setRequestProperty("User-Agent", ua);
                    if (have > 0) up.setRequestProperty("Range", "bytes=" + have + "-");
                    try { code = up.getResponseCode(); } catch (IOException e) { code = -1; }
                    String loc = up.getHeaderField("Location");
                    if (code >= 300 && code < 400 && loc != null) { target = new URL(new URL(target), loc).toString(); up.disconnect(); continue; }
                    if (tries < 6 && (code == -1 || code == 401 || code == 403 || code == 429 || code == 458 || code == 502 || code == 503 || code == 509)) {
                        up.disconnect(); tries++; Thread.sleep(700L * tries); target = url; hop = -1; continue;
                    }
                    break;
                }
                if (job.stop) return;
                if (code == 416 && have > 0) { send(id, "done", have, have, f.getAbsolutePath(), null); return; }   // already complete
                if (code != 200 && code != 206) throw new IOException("HTTP " + code);
                if (code == 200) have = 0;   // the server ignored Range: start over
                long len = up.getContentLengthLong();
                total = len > 0 ? have + len : 0;
                if (code == 206) {   // "bytes a-b/TOTAL"
                    String cr = up.getHeaderField("Content-Range");
                    if (cr != null && cr.contains("/")) try { long t = Long.parseLong(cr.substring(cr.indexOf('/') + 1).trim()); if (t > 0) total = t; } catch (NumberFormatException ignored) {}
                }
                InputStream in = up.getInputStream();
                RandomAccessFile out = new RandomAccessFile(f, "rw");
                try {
                    out.setLength(have); out.seek(have);
                    byte[] buf = new byte[256 * 1024]; int n; long last = 0;
                    send(id, "progress", have, total, null, null);
                    while (!job.stop && (n = in.read(buf)) > 0) {
                        out.write(buf, 0, n); have += n;
                        long now = System.currentTimeMillis();
                        if (now - last > 700) { last = now; send(id, "progress", have, total, null, null); }
                    }
                } finally { try { out.close(); } catch (Exception ignored) {} try { in.close(); } catch (Exception ignored) {} }
                if (job.stop) return;
                if (total > 0 && have < total) throw new IOException("connection lost");
                send(id, "done", have, total > 0 ? total : have, f.getAbsolutePath(), null);
            } catch (Exception e) {
                if (!job.stop) send(id, "error", f.exists() ? f.length() : have, total, null, e.getMessage() == null ? e.toString() : e.getMessage());
            } finally {
                synchronized (jobs) { if (jobs.get(id) == job) jobs.remove(id); }
                try { if (job.up != null) job.up.disconnect(); } catch (Exception ignored) {}
            }
        }, "doom-dl");
        job.t.start();
        call.resolve();
    }

    private static void kill(Job j) { j.stop = true; try { if (j.up != null) j.up.disconnect(); } catch (Exception ignored) {} }

    @PluginMethod
    public void stop(PluginCall call) {
        String id = call.getString("id");
        synchronized (jobs) { Job j = jobs.remove(id); if (j != null) kill(j); }
        call.resolve();
    }

    @PluginMethod
    public void remove(PluginCall call) {
        String id = call.getString("id");
        Job j; synchronized (jobs) { j = jobs.remove(id); } if (j != null) { kill(j); try { j.t.join(3000); } catch (Exception ignored) {} }
        if (id != null) fileOf(id).delete();
        call.resolve();
    }

    @PluginMethod
    public void file(PluginCall call) {
        File f = fileOf(call.getString("id", "x"));
        JSObject o = new JSObject(); o.put("path", f.getAbsolutePath()); o.put("bytes", f.exists() ? f.length() : 0); o.put("exists", f.exists());
        call.resolve(o);
    }

    @Override
    protected void handleOnDestroy() { synchronized (jobs) { for (Job j : jobs.values()) kill(j); jobs.clear(); } }
}
