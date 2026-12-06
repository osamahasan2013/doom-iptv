/* DOOM IPTV — offline downloads and live recording */
'use strict';

const MIME = { mp4: 'video/mp4', m4v: 'video/mp4', mkv: 'video/x-matroska', webm: 'video/webm', avi: 'video/x-msvideo', mov: 'video/quicktime', ts: 'video/mp2t' };

/* Writes a byte stream into IndexedDB in ~4 MB chunks (works in every browser / WebView) */
class ChunkSink {
  constructor(id, startIdx = 0) { this.id = id; this.idx = startIdx; this.buf = []; this.len = 0; }
  async write(u8) { this.buf.push(u8); this.len += u8.byteLength; if (this.len >= 4 * 1048576) await this.flush(); }
  async flush() {
    if (!this.len) return;
    const blob = new Blob(this.buf); this.buf = []; this.len = 0;
    await IDB.put('chunks', [this.id, this.idx++], blob);
  }
}
async function blobFromChunks(id, type) {
  const parts = await IDB.getRange('chunks', [id, 0], [id, Number.MAX_SAFE_INTEGER]);
  return new Blob(parts, { type });
}
const dropChunks = id => IDB.delRange('chunks', [id, 0], [id, Number.MAX_SAFE_INTEGER]).catch(() => {});
const nativeFS = () => isNative() && window.Capacitor.Plugins && window.Capacitor.Plugins.Filesystem && window.Capacitor.Plugins.Filesystem.downloadFile ? window.Capacitor.Plugins.Filesystem : null;
// Android app: our own downloader (scripts/android/Downloader.java) — big files, resume, pause, redirects
const nativeDL = () => { const C = window.Capacitor; return C && C.getPlatform && C.getPlatform() === 'android' && C.isPluginAvailable && C.isPluginAvailable('Downloader') && typeof capPlugin === 'function' ? capPlugin('Downloader') : null; };
const dlFile = d => d.id + '.' + (d.ext || 'mp4');
const rawFetch = (...a) => (window.CapacitorWebFetch || fetch)(...a);
/* Android: the app's own proxy keeps ONE connection per live channel and lets the player and a recording both
   read from it (key: the channel's .ts address). null elsewhere (browser, desktop) and for non-TS sources. */
function liveShare(item) {
  if (!window.DOOM_LIVE || !item || item.type !== 'live') return null;
  const prov = Playlists.provider(item.pl); if (!prov || prov instanceof DemoProvider) return null;
  const src = prov instanceof XtreamProvider ? prov.streamUrl(item, { format: 'ts' }) : prov.streamUrl(item);
  if (!/^https?:/i.test(src) || /\.m3u8?(\?|$)/i.test(src)) return null;
  return { key: src, url: window.DOOM_LIVE + encodeURIComponent(src) };
}

/* ---------------- downloads ---------------- */
const Downloads = {
  list: LS.get('downloads', []), ctrls: new Map(), waits: new Map(), running: false, listeners: new Set(),
  // a download that was running when the app closed carries on by itself next time (it resumes from the saved part)
  save() { LS.set('downloads', this.list.map(d => Object.assign({}, d, { status: d.status === 'running' || d.status === 'waiting' ? 'queued' : d.status }))); this.emit(); },
  emit: debounce(function () { Downloads.listeners.forEach(f => { try { f(); } catch {} }); }, 150),
  find(item) { return this.list.find(d => d.key === keyOf(item)); },
  isDone(item) { const d = this.find(item); return !!(d && d.status === 'done'); },
  add(item, extra = {}) {
    if (this.find(item)) { UI.toast(t('downloads') + ': ' + item.name); return; }
    const d = { id: uid(), key: keyOf(item), pl: item.pl, status: 'queued', bytes: 0, total: 0, ts: Date.now(), ext: item.ext || 'mp4',
      item: { type: item.type, id: item.id, pl: item.pl, name: item.name, img: item.img || extra.seriesImg || '', ext: item.ext, url: item.url, seriesId: item.seriesId, season: item.season, episode: item.episode, seriesName: item.seriesName || extra.seriesName } };
    const busy = this.list.some(x => x.status === 'running' || x.status === 'queued' || x.status === 'waiting');
    this.list.push(d); this.save();   // in the order they were asked for
    UI.toast((busy ? t('dlAddedQueue') : t('dlStarted')) + ': ' + (d.item.seriesName ? d.item.seriesName + ' ' + t('sShort') + d.item.season + t('epShort') + d.item.episode : d.item.name));
    try { navigator.storage && navigator.storage.persist && navigator.storage.persist(); } catch {}
    this.pump();
  },
  /* One download at a time, in order. A single loop (this.running) so two quick taps can never start two
     downloads at once (a 1-connection subscription then refused one of them, at random).
     It only waits while THIS app already uses all of the subscription's connections (a playing video, a
     recording): the server's own count of open connections is not used — after a pause, a delete or a restart
     it still counts the closed connection for a while, and downloads used to sit "queued" because of that.
     If the server really refuses (another device), the downloader asks again for about a minute. */
  async pump() {
    if (this.running) return; this.running = true;
    try {
      for (let next; (next = this.list.find(d => d.status === 'queued' || d.status === 'waiting'));) {
        if (!(await this.connFree(next))) {
          if (next.status === 'queued') { next.status = 'waiting'; this.emit(); }
          clearTimeout(this._wT); this._wT = setTimeout(() => this.pump(), 5000); return;
        }
        if (!this.list.includes(next) || (next.status !== 'queued' && next.status !== 'waiting')) continue;   // paused / deleted meanwhile
        try { await this.run(next); }
        catch (e) { console.warn('download', e); if (next.status === 'running') { next.status = 'error'; next.err = this.errText(e); } }
        Conn.close('dl:' + next.id); this.save();
      }
    } finally { this.running = false; }
  },
  async connFree(d) {
    const prov = Playlists.provider(d.pl);
    if (!prov || prov instanceof DemoProvider || prov instanceof M3UProvider) return true;
    let max = (Accounts.get(d.pl) || {}).max;
    if (!max) { try { const a = await prov.account(); Accounts.set(d.pl, a); max = a.max; } catch {} }
    return Conn.count(d.pl) + 1 <= (max || 1);
  },
  errText(e) {
    const m = String((e && e.message) || e || '');
    if (/HTTP (401|403|429|458|509|503)|^HTTP -1/.test(m)) return t('dlConnBusy');
    if (/HTTP 404/.test(m)) return t('dlGone');
    return m;
  },
  async run(d) {
    d.status = 'running'; d.err = null; this.emit();
    const prov = Playlists.provider(d.pl);
    if (!prov) throw new Error('subscription removed');
    const url = prov.streamUrl(d.item);
    Conn.open('dl:' + d.id, 'download', d.pl, d.item.seriesName ? d.item.seriesName + ' S' + d.item.season + 'E' + d.item.episode : d.item.name);
    if (url.startsWith('demo:')) { // simulated download for demo mode
      d.total = 50 * 1048576; d.demoUrl = url;
      while (d.bytes < d.total && d.status === 'running') { await sleep(120); d.bytes += 2.5 * 1048576; this.emit(); }
      if (d.status === 'running') { d.bytes = d.total; d.status = 'done'; }
      return;
    }
    const dl = nativeDL();
    if (dl) {
      let lastSave = Date.now(), seen = null;   // seen: bytes at the last event, for the data-usage count
      await new Promise((res, rej) => {
        let sub = null, over = false;
        const end = (fn, x) => { if (over) return; over = true; this.waits.delete(d.id); Promise.resolve(sub).then(s => s && s.remove && s.remove()).catch(() => {}); fn(x); };
        sub = dl.addListener('dl', e => {
          if (!e || e.id !== dlFile(d)) return;
          if (e.bytes != null) { if (seen != null && e.bytes > seen) Usage.dl(e.bytes - seen); seen = e.bytes; d.bytes = e.bytes; } if (e.total) d.total = e.total;
          if (e.state === 'progress') { this.emit(); if (Date.now() - lastSave > 3000) { lastSave = Date.now(); LS.set('downloads', this.list); } }
          else if (e.state === 'done') { d.nativeFile = e.path; d.status = 'done'; end(res); }
          else if (e.state === 'error') end(rej, new Error(e.msg || 'download failed'));
        });
        this.waits.set(d.id, () => end(res));   // pause / remove: stop waiting, the part already saved stays
        Promise.resolve(dl.start({ id: dlFile(d), url, ua: navigator.userAgent })).catch(e => end(rej, e));
      });
      return;
    }
    const fs = nativeFS();
    if (fs) { // iOS app: native downloader writes straight to app storage
      const path = 'doom/' + d.id + '.' + d.ext;
      const sub = await fs.addListener('progress', p => { if (p.url === url) { if (p.bytes > d.bytes) Usage.dl(p.bytes - d.bytes); d.bytes = p.bytes; d.total = p.contentLength; this.emit(); } });
      try { const r = await fs.downloadFile({ url, path, directory: 'DATA', recursive: true, progress: true }); d.nativePath = r.path || path; d.status = 'done'; }
      finally { sub && sub.remove && sub.remove(); }
      return;
    }
    const ctrl = new AbortController(); this.ctrls.set(d.id, ctrl);
    const headers = d.bytes ? { Range: 'bytes=' + d.bytes + '-' } : {};
    const res = await rawFetch(url, { headers, signal: ctrl.signal });
    if (!res.ok && res.status !== 206) throw new Error('HTTP ' + res.status);
    if (d.bytes && res.status !== 206) { await dropChunks(d.id); d.bytes = 0; d.chunks = 0; } // server ignored Range: restart
    const len = +res.headers.get('content-length') || 0; if (len) d.total = d.bytes + len;
    const sink = new ChunkSink(d.id, d.chunks || 0); const reader = res.body.getReader();
    let lastSave = Date.now();
    try {
      for (;;) {
        const { done, value } = await reader.read(); if (done) break;
        await sink.write(value); d.bytes += value.byteLength; Usage.dl(value.byteLength);
        if (sink.idx !== d.chunks) { d.chunks = sink.idx; }
        if (Date.now() - lastSave > 2000) { lastSave = Date.now(); this.emit(); LS.set('downloads', this.list); }
      }
      await sink.flush(); d.chunks = sink.idx; d.status = 'done';
    } catch (e) {
      // keep only fully flushed chunks so resume (HTTP Range) continues from a clean boundary
      d.bytes -= sink.len; d.chunks = sink.idx;
      if (d.status === 'paused') return; throw e;
    } finally { this.ctrls.delete(d.id); }
  },
  stopNative(d) { const dl = nativeDL(); if (dl) Promise.resolve(dl.stop({ id: dlFile(d) })).catch(() => {}); const w = this.waits.get(d.id); w && w(); },
  pause(d) { if (d.status === 'running') { d.status = 'paused'; const c = this.ctrls.get(d.id); c && c.abort(); this.stopNative(d); } else if (d.status === 'queued' || d.status === 'waiting') d.status = 'paused'; this.save(); },
  resume(d) { d.status = 'queued'; d.err = null; this.save(); this.pump(); },
  async remove(d) {
    if (d.status === 'running') { d.status = 'paused'; const c = this.ctrls.get(d.id); c && c.abort(); this.stopNative(d); }
    this.list = this.list.filter(x => x !== d); this.save();
    { const dl = nativeDL(); if (dl) try { await dl.remove({ id: dlFile(d) }); } catch {} }
    await dropChunks(d.id);
    const fs = nativeFS(); if (fs && d.nativePath) { try { await fs.deleteFile({ path: 'doom/' + d.id + '.' + d.ext, directory: 'DATA' }); } catch {} }
  },
  /* the finished downloads in the order shown, played like a favourites list: next / previous, the side panel and
     "next up" at the end go through them. Each entry is opened from its own file (ctx.opener). */
  queue() {
    const done = this.list.filter(d => d.status === 'done');
    const list = done.map(d => Object.assign({}, d.item, { offline: true, _dl: d.id }));
    return { list, kind: 'list', name: t('downloads'), opener: (it, ctx, opts) => { const d = this.list.find(x => x.id === it._dl); return d && this.play(d, ctx, opts); } };
  },
  async play(d, ctx, extra) {
    if (!ctx) { ctx = this.queue(); ctx.index = Math.max(0, ctx.list.findIndex(x => x._dl === d.id)); if (!ctx.list.length) ctx = null; }
    const it = ctx ? ctx.list[ctx.index] : Object.assign({}, d.item, { offline: true });
    const go = o => Player.open(it, ctx, Object.assign({}, extra || {}, o));
    if (d.demoUrl) return go({ url: d.demoUrl });
    if (d.nativeFile) {   // through the app's local server: seeking works (the WebView's own file server can't seek)
      const px = window.DOOM_PROXY && /\/v\?u=$/.test(window.DOOM_PROXY) ? window.DOOM_PROXY.replace(/\/v\?u=$/, '/f?p=') + encodeURIComponent(d.nativeFile) : window.Capacitor.convertFileSrc('file://' + d.nativeFile);
      return go({ url: px, mime: MIME[d.ext] });
    }
    if (d.nativePath) return go({ url: window.Capacitor.convertFileSrc(d.nativePath) });
    const blob = await blobFromChunks(d.id, MIME[d.ext] || 'video/mp4');
    const url = URL.createObjectURL(blob);
    go({ url, mime: d.ext === 'ts' ? 'ts' : '' });
  },
  canSave(d) { return !d.nativePath; },   // iOS keeps files inside the app (no Downloads folder to copy to)
  async saveToDevice(d) {
    if (d.demoUrl) return UI.toast(t('demoNote'));
    const dl = nativeDL();
    if (dl && d.nativeFile) {   // Android: copy into the device's Downloads folder (Download/DOOM IPTV)
      if (d._saving) return; d._saving = true;
      const name = (d.item.seriesName ? d.item.seriesName + ' S' + String(d.item.season).padStart(2, '0') + 'E' + String(d.item.episode).padStart(2, '0') : d.item.name).replace(/[\\/:*?"<>|]+/g, '_').trim() + '.' + d.ext;
      UI.toast(t('dlSaving'));
      try { const r = await dl.export({ id: dlFile(d), name, mime: MIME[d.ext] || 'video/mp4' }); UI.toast(t('dlSavedTo') + ' ' + ((r && r.where) || 'Download/DOOM IPTV')); }
      catch (e) { UI.toast(t('dlError') + ': ' + ((e && e.message) || e)); }
      finally { d._saving = false; }
      return;
    }
    const blob = await blobFromChunks(d.id, MIME[d.ext] || 'video/mp4');
    const a = h('a', { href: URL.createObjectURL(blob), download: (d.item.seriesName ? d.item.seriesName + ' S' + d.item.season + 'E' + d.item.episode : d.item.name).replace(/[\\/:*?"<>|]+/g, '_') + '.' + d.ext });
    document.body.appendChild(a); a.click(); setTimeout(() => a.remove(), 1000);
  },
  usage() { return this.list.reduce((s, d) => s + (d.bytes || 0), 0); }
};

/* ---------------- recordings (live TV) ---------------- */
const Recorder = {
  list: LS.get('recordings', []), ctrls: new Map(), listeners: new Set(),
  save() { LS.set('recordings', this.list); this.emit(); },
  emit: debounce(function () { Recorder.listeners.forEach(f => { try { f(); } catch {} }); }, 150),
  isRecording(item) { return this.list.some(r => r.status === 'recording' && r.key === keyOf(item)); },
  async toggle(item) {
    const r = this.list.find(x => x.status === 'recording' && x.key === keyOf(item));
    if (r) return this.stop(r);
    return this.start(item, 0);
  },
  schedule(item, startMs, minutes) {
    this.list.unshift({ id: uid(), key: keyOf(item), pl: item.pl, item: { type: 'live', id: item.id, pl: item.pl, name: item.name, img: item.img, url: item.url }, status: 'scheduled', start: startMs, minutes, bytes: 0, ts: Date.now() });
    this.save(); UI.toast(t('scheduled') + ': ' + item.name);
  },
  async start(item, minutes, existing) {
    const prov = Playlists.provider(item.pl);
    if (!prov) return;
    const sh = liveShare(item);
    const P = typeof Player !== 'undefined' ? Player : null, onScreen = P && P.open_ && P.item && !P.opts.url && !P.opts.catchup && P.item.type === 'live' && keyOf(P.item) === keyOf(item);
    let join = false;   // the channel on screen: share its connection
    if (!(prov instanceof DemoProvider)) {
      const c = await Conn.canOpenExtra(item.pl, sh && sh.key);
      if (!c.ok && sh && onScreen) join = true;
      else if (!c.ok) {
        // honest about what is possible: the channel being watched can be recorded (Android app), another one needs a second connection
        UI.alert(t('connLimitTitle'), t('connLimit', { n: c.max }) + '\n\n' + t(window.DOOM_LIVE ? 'recOtherCh' : 'recNeedsApp'));
        if (existing) { existing.status = 'error'; existing.err = 'connections'; this.save(); } return;
      }
    }
    const r = existing || { id: uid(), key: keyOf(item), pl: item.pl, item: { type: 'live', id: item.id, pl: item.pl, name: item.name, img: item.img, url: item.url }, bytes: 0, ts: Date.now() };
    if (!existing) this.list.unshift(r);
    r.status = 'recording'; r.started = Date.now(); r.minutes = minutes || r.minutes || 0; r.chunks = 0; this.save();
    UI.toast('● ' + t('recording') + ': ' + item.name);
    const url = sh ? sh.url : prov instanceof XtreamProvider ? prov.streamUrl(item, { format: 'ts' }) : prov.streamUrl(item);
    Conn.open('rec:' + r.id, 'record', item.pl, item.name, sh && sh.key);
    if (join || (sh && onScreen)) P.joinShare(sh);   // on screen: one connection for both, even when two are allowed
    const ctrl = new AbortController(); this.ctrls.set(r.id, ctrl);
    if (r.minutes) r.timer = setTimeout(() => this.stop(r), r.minutes * 60000);
    if (url.startsWith('demo:')) {
      r.demoUrl = url;
      (async () => { while (r.status === 'recording') { await sleep(1000); r.bytes += 600000; this.emit(); } })();
      return;
    }
    try {
      const res = await rawFetch(url, { signal: ctrl.signal });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const sink = new ChunkSink('rec:' + r.id); const reader = res.body.getReader();
      try {
        for (;;) { const { done, value } = await reader.read(); if (done) break; await sink.write(value); r.bytes += value.byteLength; this.emit(); }
      } finally { await sink.flush(); r.chunks = sink.idx; }
      if (r.status === 'recording') r.status = 'done';
    } catch (e) {
      if (r.status === 'recording') { r.status = r.bytes > 0 ? 'done' : 'error'; r.err = String(e.message || e); }
    } finally {
      this.ctrls.delete(r.id); Conn.close('rec:' + r.id); r.ended = Date.now(); this.save();
      Player.open_ && Player.updateRecBadge();
    }
  },
  stop(r) {
    clearTimeout(r.timer);
    if (r.status === 'recording') { r.status = 'done'; r.ended = Date.now(); const c = this.ctrls.get(r.id); c && c.abort(); Conn.close('rec:' + r.id); }
    else if (r.status === 'scheduled') r.status = 'cancelled';
    this.save(); Player.open_ && Player.updateRecBadge();
  },
  async remove(r) { this.stop(r); this.list = this.list.filter(x => x !== r); this.save(); await dropChunks('rec:' + r.id); },
  async play(r) {
    const it = Object.assign({}, r.item, { type: 'live', name: r.item.name + ' — ' + new Date(r.started || r.ts).toLocaleString() });
    if (r.demoUrl) return Player.open(it, null, { url: r.demoUrl.replace('demo:live', 'demo:movie'), catchup: t('recordings'), recording: true });
    const blob = await blobFromChunks('rec:' + r.id, 'video/mp2t');
    Player.open(it, null, { url: URL.createObjectURL(blob), mime: 'ts', catchup: t('recordings'), recording: true });
  },
  async saveToDevice(r) {
    if (r.demoUrl) return UI.toast(t('demoNote'));
    const blob = await blobFromChunks('rec:' + r.id, 'video/mp2t');
    const a = h('a', { href: URL.createObjectURL(blob), download: (r.item.name + ' ' + new Date(r.started || r.ts).toISOString().slice(0, 16)).replace(/[\\/:*?"<>|]+/g, '_') + '.ts' });
    document.body.appendChild(a); a.click(); setTimeout(() => a.remove(), 1000);
  },
  tick() {
    const now = Date.now();
    for (const r of this.list) {
      if (r.status === 'scheduled' && r.start <= now) {
        const endAt = r.start + r.minutes * 60000;
        if (now < endAt) this.start(r.item, Math.ceil((endAt - now) / 60000), r); else { r.status = 'missed'; this.save(); }
      }
    }
  },
  init() {
    // recordings interrupted by closing the app are kept as finished files
    for (const r of this.list) if (r.status === 'recording') { r.status = r.bytes ? 'done' : 'error'; }
    this.save(); setInterval(() => this.tick(), 15000); this.tick();
  }
};
