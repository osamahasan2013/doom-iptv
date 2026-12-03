/* DOOM IPTV — internet data used: per day, split by Live / Movies / Series / Downloads (+ the rest of the app).
   Android app: the system's own count of this app's traffic (exact), shared out to whatever was playing.
   Elsewhere: what the player loaded (hls.js fragments, mpegts.js speed over time, or the bytes the
   browser fed to the decoder) — pictures and lists are not counted there. */
'use strict';
Object.assign(I18N.en, {
  usage: 'Data usage', usageOpen: 'Open the dashboard', usageHint: 'Internet used per day, week and month — total and per section',
  uToday: 'Today', uWeek: 'Last 7 days', uMonth: 'This month', uLast30: 'Last 30 days', uOther: 'Browsing & pictures', uTotal: 'Total',
  uReset: 'Reset counters', uResetAsk: 'Delete all data-usage history?', uExact: 'Counted by Android for this app (exact).',
  uApprox: 'Counted from what the player loaded and what was downloaded (pictures and lists not included).', uDownloads: 'Downloads', uNone: 'Nothing used yet', uPerDay: 'Per day'
});
Object.assign(I18N.ar, {
  usage: 'استهلاك الإنترنت', usageOpen: 'فتح لوحة الاستهلاك', usageHint: 'الإنترنت المستهلك يومياً وأسبوعياً وشهرياً — الإجمالي ولكل قسم',
  uToday: 'اليوم', uWeek: 'آخر 7 أيام', uMonth: 'هذا الشهر', uLast30: 'آخر 30 يوماً', uOther: 'التصفح والصور', uTotal: 'الإجمالي',
  uReset: 'تصفير العدّاد', uResetAsk: 'حذف كل سجل استهلاك الإنترنت؟', uExact: 'محسوب من أندرويد لهذا التطبيق (دقيق).',
  uApprox: 'محسوب مما حمّله المشغل وما تم تنزيله (الصور والقوائم غير محسوبة).', uDownloads: 'التحميلات', uNone: 'لا يوجد استهلاك بعد', uPerDay: 'لكل يوم'
});

const USAGE_SECS = ['live', 'movies', 'series', 'downloads', 'other'];
const USAGE_COLORS = { live: '#ef4444', movies: '#3b82f6', series: '#a855f7', downloads: '#22c55e', other: '#94a3b8' };

const Usage = {
  key: 'doomUsage', d: null, mode: '',
  load() { if (!this.d) { this.d = LS.get(this.key, null) || { days: {} }; if (!this.d.days) this.d.days = {}; } return this.d; },
  save() { clearTimeout(this._s); this._s = setTimeout(() => { this.prune(); LS.set(this.key, this.d); }, 1500); },
  prune() { const ks = Object.keys(this.d.days).sort(); while (ks.length > 400) delete this.d.days[ks.shift()]; },
  dayKey(d) { return Clock.fmt('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' }).format(d || Clock.now()); },
  add(sec, bytes) {
    if (!(bytes > 0) || !isFinite(bytes)) return;
    const day = this.load().days[this.dayKey()] || (this.d.days[this.dayKey()] = {});
    day[sec] = (day[sec] || 0) + Math.round(bytes); this.save();
  },
  /* bytes a download brought in. On Android the system's count already contains them (the downloader runs inside
     the app), so they are kept aside and taken out of that count at the next tick instead of being added twice;
     elsewhere nothing else counts them, so they are added straight away. */
  dl(bytes) {
    if (!(bytes > 0)) return;
    if (this.mode === 'android' || this.mode === '') this._dlPend = (this._dlPend || 0) + bytes;
    else this.add('downloads', bytes);
  },
  /* what is playing right now → which section the data belongs to */
  section() {
    if (typeof Player === 'undefined' || !Player.open_ || !Player.item) return 'other';
    const ty = Player.item.type; return ty === 'movie' ? 'movies' : ty === 'episode' || ty === 'series' ? 'series' : 'live';
  },
  async nativeBytes() {
    try { const P = typeof capPlugin === 'function' && capPlugin('NativePlayer'); if (!P || !P.traffic) return null; const r = await P.traffic(); return r && r.ok ? +r.bytes : null; } catch { return null; }
  },
  async tick() {
    // Android: the system's byte count for the app
    if (this.mode !== 'player') {
      const b = await this.nativeBytes();
      if (b != null) {
        this.mode = 'android';
        if (this._nb != null && b >= this._nb) {
          const all = b - this._nb, dl = Math.min(all, this._dlPend || 0);   // the downloads' share of this stretch
          this.add('downloads', dl); this.add(this.section(), all - dl);
          this._dlPend = (this._dlPend || 0) - dl;
        } else this._dlPend = 0;
        this._nb = b; return;
      }
      this.mode = 'player';
      if (this._dlPend) { this.add('downloads', this._dlPend); this._dlPend = 0; }
    }
    // elsewhere: the player's own count, per stream
    const e = typeof Player !== 'undefined' && Player.open_ && Player.engine;
    if (!e || !e.bytes) { this._eng = null; return; }
    const v = e.bytes() || 0;
    if (this._eng !== e) { this._eng = e; this._ev = 0; }
    if (v > this._ev) { this.add(this.section(), v - this._ev); this._ev = v; }
  },
  start() {
    if (this._iv) return; this.load();
    this._iv = setInterval(() => this.tick(), 4000); this.tick();
    // count what is in flight before the app is put away
    document.addEventListener('visibilitychange', () => { if (document.hidden) { this.tick(); clearTimeout(this._s); this.prune(); LS.set(this.key, this.d); } });
  },
  /* totals over the last n days (n = 1 today, 7 week) or since the 1st of this month (n = 'month') */
  sum(n) {
    const out = { live: 0, movies: 0, series: 0, downloads: 0, other: 0, total: 0 }, now = Clock.now(), today = this.dayKey(now);
    for (const [k, v] of Object.entries(this.load().days)) {
      let inside;
      if (n === 'month') inside = k.slice(0, 7) === today.slice(0, 7);
      else { const age = Math.round((Date.parse(today) - Date.parse(k)) / 864e5); inside = age >= 0 && age < n; }
      if (!inside) continue;
      for (const s of USAGE_SECS) { out[s] += v[s] || 0; out.total += v[s] || 0; }
    }
    return out;
  },
  fmt(b) {
    if (!b) return '0 MB';
    const mb = b / 1048576; if (mb < 1024) return (mb < 10 ? mb.toFixed(1) : Math.round(mb)) + ' MB';
    const gb = mb / 1024; return (gb < 10 ? gb.toFixed(2) : gb.toFixed(1)) + ' GB';
  },
  label(s) { return s === 'other' ? t('uOther') : s === 'downloads' ? t('uDownloads') : t(s); },

  /* ---------- the dashboard ---------- */
  open() {
    this.tick();
    const box = h('div', { class: 'usage' });
    const draw = per => {
      box.innerHTML = '';
      const tabs = h('div', { class: 'u-tabs' });
      [['1', t('uToday')], ['7', t('uWeek')], ['month', t('uMonth')]].forEach(([k, lab]) => {
        const b = h('button', { class: 'u-tab' + (k === per ? ' on' : '') }, lab, h('b', {}, this.fmt(this.sum(k === 'month' ? 'month' : +k).total)));
        b.addEventListener('click', () => { draw(k); const f = $$('.u-tab', box).find(x => x.classList.contains('on')); f && f.focus(); });
        tabs.appendChild(b);
      });
      box.appendChild(tabs);
      const s = this.sum(per === 'month' ? 'month' : +per), max = Math.max(1, ...USAGE_SECS.map(x => s[x]));
      // per section
      const list = h('div', { class: 'u-secs' });
      for (const sec of USAGE_SECS) {
        if (sec === 'other' && this.mode !== 'android' && !s.other) continue;
        const pct = s.total ? Math.round(s[sec] / s.total * 100) : 0;
        list.appendChild(h('div', { class: 'u-sec' },
          h('div', { class: 'u-sh' }, h('i', { style: { background: USAGE_COLORS[sec] } }), h('span', {}, this.label(sec)), h('b', {}, this.fmt(s[sec])), h('small', {}, pct + '%')),
          h('div', { class: 'u-bar' }, h('div', { style: { width: (s[sec] / max * 100) + '%', background: USAGE_COLORS[sec] } }))));
      }
      box.appendChild(h('div', { class: 'u-card' }, h('div', { class: 'u-total' }, h('span', {}, t('uTotal')), h('b', {}, this.fmt(s.total))), list));
      // last 30 days, stacked per section
      const days = [], now = Clock.now();
      for (let i = 29; i >= 0; i--) { const k = this.dayKey(new Date(now.getTime() - i * 864e5)); days.push([k, this.load().days[k] || {}]); }
      const dmax = Math.max(1, ...days.map(([, v]) => USAGE_SECS.reduce((a, x) => a + (v[x] || 0), 0)));
      const chart = h('div', { class: 'u-chart' });
      for (const [i, [k, v]] of days.entries()) {
        const tot = USAGE_SECS.reduce((a, x) => a + (v[x] || 0), 0), col = h('div', { class: 'u-col', title: k + ' · ' + this.fmt(tot) });
        for (const x of USAGE_SECS) if (v[x]) col.appendChild(h('i', { style: { height: (v[x] / dmax * 100) + '%', background: USAGE_COLORS[x] } }));
        chart.appendChild(h('div', { class: 'u-day' }, col, h('small', {}, (29 - i) % 5 === 0 ? String(+k.slice(8)) : '\u00a0')));
      }
      box.appendChild(h('div', { class: 'u-card' }, h('h4', {}, t('uLast30'), h('small', {}, t('uPerDay') + ' · ' + t('uToday') + ': ' + this.fmt(this.sum(1).total))), chart,
        h('div', { class: 'u-legend' }, ...USAGE_SECS.filter(x => x !== 'other' || this.mode === 'android').map(x => h('span', {}, h('i', { style: { background: USAGE_COLORS[x] } }), this.label(x))))));
      const reset = h('button', { class: 'btn ghost' }, t('uReset'));
      reset.addEventListener('click', async () => { if (await UI.confirm(t('usage'), t('uResetAsk'))) { this.d = { days: {} }; LS.set(this.key, this.d); draw(per); } });
      box.appendChild(h('div', { class: 'u-foot' }, h('small', { class: 'muted' }, this.mode === 'android' ? t('uExact') : t('uApprox')), reset));
    };
    draw('1');
    UI.modal(t('usage'), box, { cls: 'usage-modal' });
    setTimeout(() => { const f = $('.u-tab.on', box); f && f.focus(); }, 60);
  }
};
window.Usage = Usage;
