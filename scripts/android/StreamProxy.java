package __PKG__;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URL;
import java.net.URLDecoder;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import java.util.Map;

/**
 * Local video proxy for movies and episodes (DOOM IPTV).
 *
 * The WebView's video player opens a second connection when it jumps to another part of a file
 * (resume, seeking, reading the index at the end of the file) while the first one is still open.
 * IPTV servers that allow one connection per subscription refuse that second connection, so
 * resuming hangs or fails. This proxy sits in between and keeps exactly ONE connection per stream
 * open to the server: a new request first closes the previous one.
 *
 * GET http://127.0.0.1:PORT/v?u=<url-encoded stream url>   (Range header passed through)
 */
public class StreamProxy {
    private ServerSocket server;
    private volatile boolean running;
    private final Map<String, Session> current = new HashMap<>();

    private static class Session {
        HttpURLConnection up; Socket client; volatile boolean dead;
        void kill() {
            dead = true;
            try { if (up != null) up.disconnect(); } catch (Exception ignored) {}
            try { if (client != null) client.close(); } catch (Exception ignored) {}
        }
    }

    public int start() {
        try {
            server = new ServerSocket(0, 16, InetAddress.getByName("127.0.0.1"));
            running = true;
            Thread t = new Thread(() -> {
                while (running) {
                    try { final Socket s = server.accept(); new Thread(() -> handle(s)).start(); }
                    catch (IOException e) { if (!running) break; }
                }
            });
            t.setDaemon(true); t.start();
            return server.getLocalPort();
        } catch (IOException e) { return 0; }
    }

    public void stop() { running = false; try { server.close(); } catch (Exception ignored) {} synchronized (current) { for (Session s : current.values()) s.kill(); current.clear(); } synchronized (hubs) { for (Hub h : hubs.values()) h.kill(); hubs.clear(); } }

    private void handle(Socket client) {
        Session me = new Session(); me.client = client; String key = null; boolean keep = false;
        try {
            client.setSoTimeout(30000);
            BufferedReader in = new BufferedReader(new InputStreamReader(client.getInputStream(), "ISO-8859-1"));
            String line = in.readLine(); if (line == null) { client.close(); return; }
            String[] parts = line.split(" "); String method = parts[0]; String path = parts.length > 1 ? parts[1] : "/";
            Map<String, String> hdr = new HashMap<>();
            while ((line = in.readLine()) != null && line.length() > 0) { int i = line.indexOf(':'); if (i > 0) hdr.put(line.substring(0, i).trim().toLowerCase(), line.substring(i + 1).trim()); }
            OutputStream out = client.getOutputStream();
            if (path.startsWith("/f?p=")) { serveFile(URLDecoder.decode(path.substring(5).split("&")[0], "UTF-8"), method, hdr, out); return; }
            if (path.startsWith("/live?u=")) { keep = liveJoin(URLDecoder.decode(path.substring(8).split("&")[0], "UTF-8"), hdr.get("user-agent"), client, out); return; }
            int q = path.indexOf("u="); if (q < 0) { reply(out, "400 Bad Request"); client.close(); return; }
            String target = URLDecoder.decode(path.substring(q + 2).split("&")[0], "UTF-8");
            key = target;
            // one connection per stream: close the previous one before opening the new one
            boolean replaced;
            synchronized (current) { Session old = current.get(key); replaced = old != null; if (old != null) old.kill(); current.put(key, me); }
            HttpURLConnection up = null; int code = 0; int tries = 0; final String first = target;
            for (int hop = 0; hop < 6; hop++) {   // follow redirects ourselves (also http <-> https)
                if (me.dead) return;
                up = (HttpURLConnection) new URL(target).openConnection(); me.up = up;
                up.setInstanceFollowRedirects(false); up.setConnectTimeout(15000); up.setReadTimeout(30000);
                up.setRequestMethod("HEAD".equals(method) ? "HEAD" : "GET");
                up.setRequestProperty("Connection", "close");
                if (hdr.containsKey("range")) up.setRequestProperty("Range", hdr.get("range"));
                if (hdr.containsKey("user-agent")) up.setRequestProperty("User-Agent", hdr.get("user-agent"));
                try { code = up.getResponseCode(); } catch (IOException e) { code = -1; }
                if (code >= 300 && code < 400 && up.getHeaderField("Location") != null) { target = new URL(new URL(target), up.getHeaderField("Location")).toString(); up.disconnect(); continue; }
                // the server may still count the connection we just closed: wait a moment and ask again
                if ((replaced || tries > 0) && tries < 10 && (code == -1 || code == 401 || code == 403 || code == 429 || code == 458 || code == 502 || code == 503 || code == 509)) {
                    up.disconnect(); tries++; Thread.sleep(200L * tries); target = first; hop = -1; continue;
                }
                if (code == -1) throw new IOException("no answer");
                break;
            }
            if (me.dead) return;
            StringBuilder sb = new StringBuilder();
            String msg = up.getResponseMessage();
            sb.append("HTTP/1.1 ").append(code).append(' ').append(msg == null ? "" : msg).append("\r\n");
            for (String h : new String[] { "Content-Type", "Content-Length", "Content-Range", "Accept-Ranges", "Last-Modified", "ETag" }) {
                String v = up.getHeaderField(h); if (v != null) sb.append(h).append(": ").append(v).append("\r\n");
            }
            if (up.getHeaderField("Accept-Ranges") == null && code == 206) sb.append("Accept-Ranges: bytes\r\n");
            sb.append("Access-Control-Allow-Origin: *\r\nConnection: close\r\n\r\n");
            out.write(sb.toString().getBytes("ISO-8859-1")); out.flush();
            if ("HEAD".equals(method)) return;
            InputStream body = code >= 400 ? up.getErrorStream() : up.getInputStream();
            if (body == null) return;
            byte[] buf = new byte[64 * 1024]; int n;
            while (!me.dead && (n = body.read(buf)) > 0) out.write(buf, 0, n);
            out.flush();
        } catch (Exception ignored) {
        } finally {
            if (key != null) synchronized (current) { if (current.get(key) == me) current.remove(key); }
            if (!keep) me.kill();
        }
    }

    /**
     * A downloaded movie from the app's own storage, with seeking (Range). The WebView's built-in file server
     * answers every partial request from the start of the file, so a downloaded movie could not be jumped in.
     * GET /f?p=<absolute path>   — only files of the app's download folder.
     */
    private static void serveFile(String p, String method, Map<String, String> hdr, OutputStream out) throws IOException {
        java.io.File f = new java.io.File(p);
        if (p.contains("..") || !p.contains("/files/doom/") || !f.isFile()) { reply(out, "404 Not Found"); return; }
        long size = f.length(), from = 0, to = size - 1; boolean part = false;
        String r = hdr.get("range");
        if (r != null && r.startsWith("bytes=")) {
            String[] ab = r.substring(6).split(",")[0].split("-", -1);
            try {
                if (ab[0].isEmpty()) { long n = Long.parseLong(ab[1]); from = Math.max(0, size - n); }
                else { from = Long.parseLong(ab[0]); if (ab.length > 1 && !ab[1].isEmpty()) to = Math.min(size - 1, Long.parseLong(ab[1])); }
                part = true;
            } catch (NumberFormatException ignored) {}
            if (from >= size) { out.write(("HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */" + size + "\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").getBytes("ISO-8859-1")); return; }
        }
        String low = p.toLowerCase(), type = low.endsWith(".mkv") ? "video/x-matroska" : low.endsWith(".webm") ? "video/webm" : low.endsWith(".avi") ? "video/x-msvideo" : low.endsWith(".ts") ? "video/mp2t" : "video/mp4";
        long len = to - from + 1;
        StringBuilder sb = new StringBuilder(part ? "HTTP/1.1 206 Partial Content\r\n" : "HTTP/1.1 200 OK\r\n");
        sb.append("Content-Type: ").append(type).append("\r\nAccept-Ranges: bytes\r\nContent-Length: ").append(len).append("\r\n");
        if (part) sb.append("Content-Range: bytes ").append(from).append('-').append(to).append('/').append(size).append("\r\n");
        sb.append("Access-Control-Allow-Origin: *\r\nConnection: close\r\n\r\n");
        out.write(sb.toString().getBytes("ISO-8859-1")); out.flush();
        if ("HEAD".equals(method)) return;
        try (java.io.RandomAccessFile in = new java.io.RandomAccessFile(f, "r")) {
            in.seek(from); byte[] buf = new byte[256 * 1024]; long left = len; int n;
            while (left > 0 && (n = in.read(buf, 0, (int) Math.min(buf.length, left))) > 0) { out.write(buf, 0, n); left -= n; }
            out.flush();
        }
    }

    /* ---------------- live channels: ONE connection to the server, any number of readers ----------------
     * GET /live?u=<url-encoded live stream url (MPEG-TS)>
     * Watching a channel and recording it at the same time used to open two connections to the server; a
     * subscription that allows one refused the second ("one player at a time"). Every reader of the same
     * channel here shares the one connection: the first opens it, the others join the running stream at the
     * next TS packet, and it closes a few seconds after the last reader leaves. Each reader has its own queue,
     * so a paused or slow player never holds up a recording (a reader that falls far behind is dropped). */
    private static final int TS = 188;
    private static final long MAX_QUEUE = 24L * 1024 * 1024;
    private final Map<String, Hub> hubs = new HashMap<>();

    private static class Reader {
        final Socket s; final OutputStream out; final LinkedBlockingQueue<byte[]> q = new LinkedBlockingQueue<>();
        volatile long queued; volatile boolean dead, synced;
        Reader(Socket s, OutputStream out) { this.s = s; this.out = out; }
        void kill() { dead = true; q.offer(new byte[0]); try { s.close(); } catch (Exception ignored) {} }
    }
    private class Hub {
        final String url, ua; final List<Reader> readers = new ArrayList<>();
        volatile HttpURLConnection up; volatile boolean dead, ready; volatile String error; volatile String type = "video/mp2t";
        long offset; long emptySince;
        Hub(String url, String ua) { this.url = url; this.ua = ua; }
        void kill() { dead = true; try { if (up != null) up.disconnect(); } catch (Exception ignored) {} synchronized (readers) { for (Reader r : readers) r.kill(); readers.clear(); } }
    }

    private boolean liveJoin(String url, String ua, Socket client, OutputStream out) throws Exception {
        Hub hub; boolean fresh = false;
        synchronized (hubs) {
            hub = hubs.get(url);
            if (hub == null || hub.dead) { hub = new Hub(url, ua); hubs.put(url, hub); fresh = true; }
        }
        if (fresh) { final Hub hb = hub; Thread t = new Thread(() -> pump(hb), "doom-live"); t.setDaemon(true); t.start(); }
        // wait until the server answered (it may refuse for a while if it still counts a connection just closed)
        for (int i = 0; i < 900 && !hub.ready && !hub.dead; i++) Thread.sleep(100);
        if (!hub.ready) { reply(out, "502 Bad Gateway"); client.close(); return false; }
        client.setSoTimeout(0);
        out.write(("HTTP/1.1 200 OK\r\nContent-Type: " + hub.type + "\r\nCache-Control: no-cache\r\nAccess-Control-Allow-Origin: *\r\nConnection: close\r\n\r\n").getBytes("ISO-8859-1"));
        out.flush();
        final Reader r = new Reader(client, out);
        synchronized (hub.readers) { if (hub.dead) { client.close(); return false; } hub.readers.add(r); }
        Thread w = new Thread(() -> {   // this reader's own writer: a slow reader only fills its own queue
            try {
                while (!r.dead) {
                    byte[] b = r.q.poll(30, TimeUnit.SECONDS);
                    if (b == null) continue;
                    if (b.length == 0) break;
                    r.queued -= b.length; r.out.write(b);
                }
            } catch (Exception ignored) {
            } finally { r.kill(); }
        }, "doom-live-w");
        w.setDaemon(true); w.start();
        return true;
    }

    private void pump(Hub hub) {
        try {
            HttpURLConnection up = null; int code = 0; String target = hub.url;
            for (int hop = 0, tries = 0; hop < 8; hop++) {
                if (hub.dead) return;
                up = (HttpURLConnection) new URL(target).openConnection(); hub.up = up;
                up.setInstanceFollowRedirects(false); up.setConnectTimeout(15000); up.setReadTimeout(30000);
                up.setRequestProperty("Connection", "close");
                if (hub.ua != null) up.setRequestProperty("User-Agent", hub.ua);
                try { code = up.getResponseCode(); } catch (IOException e) { code = -1; }
                String loc = up.getHeaderField("Location");
                if (code >= 300 && code < 400 && loc != null) { target = new URL(new URL(target), loc).toString(); up.disconnect(); continue; }
                // the player's own connection was closed a moment ago: the server may still count it
                if (tries < 12 && (code == -1 || code == 401 || code == 403 || code == 429 || code == 458 || code == 502 || code == 503 || code == 509)) {
                    up.disconnect(); tries++; for (long w = Math.min(600L * tries, 5000L); w > 0 && !hub.dead; w -= 100) Thread.sleep(100); target = hub.url; hop = -1; continue;
                }
                break;
            }
            if (code != 200 && code != 206) { hub.error = "HTTP " + code; return; }
            String ct = up.getContentType(); if (ct != null && !ct.contains("html")) hub.type = ct;
            hub.ready = true;
            InputStream in = up.getInputStream(); byte[] buf = new byte[64 * 1024]; int n;
            while (!hub.dead && (n = in.read(buf)) > 0) {
                long start = hub.offset; hub.offset += n;
                synchronized (hub.readers) {
                    for (int i = hub.readers.size() - 1; i >= 0; i--) {
                        Reader r = hub.readers.get(i);
                        if (r.dead) { hub.readers.remove(i); continue; }
                        int from = 0;
                        if (!r.synced) { from = (int) ((TS - (start % TS)) % TS); if (from >= n) continue; r.synced = true; }   // join at a packet boundary
                        if (r.queued > MAX_QUEUE) { r.kill(); hub.readers.remove(i); continue; }   // stopped reading (paused): let it go
                        byte[] b = new byte[n - from]; System.arraycopy(buf, from, b, 0, b.length); r.queued += b.length; r.q.offer(b);
                    }
                    long now = System.currentTimeMillis();
                    if (hub.readers.isEmpty()) { if (hub.emptySince == 0) hub.emptySince = now; else if (now - hub.emptySince > 4000) break; }   // nobody left: close
                    else hub.emptySince = 0;
                }
            }
        } catch (Exception e) {
            hub.error = String.valueOf(e.getMessage());
        } finally {
            synchronized (hubs) { if (hubs.get(hub.url) == hub) hubs.remove(hub.url); }
            hub.kill();
        }
    }

    private static void reply(OutputStream out, String status) throws IOException {
        out.write(("HTTP/1.1 " + status + "\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").getBytes("ISO-8859-1"));
    }
}
