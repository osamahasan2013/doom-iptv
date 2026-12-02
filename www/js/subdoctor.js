/* DOOM IPTV — "Connections & check" for a subscription.
   1. Connections: how many the server counts, which ones are this device's (what is playing / downloading /
      recording, with a stop button for each), and how many belong to someone else.
      An Xtream subscriber account cannot see other devices' addresses or end their connections: the server only
      gives the number (active_cons). Only the provider's panel can do that — so the app says so instead of
      pretending, and can wait with you until the server lets go of a connection that was already closed.
   2. Check: when a subscription shows "Failed", goes step by step through what can be wrong (internet, server
      address, login, subscription state, connections) and fixes what the app can fix itself — a server address
      that changed (other port, https) is found and saved. */
'use strict';
Object.assign(I18N.en, {
  sdBtn: 'Connections & check', sdConns: 'Connections', sdCheck: 'Check the subscription', sdRun: 'Check now', sdServer: 'The server counts',
  sdThis: 'This device', sdOther: 'Another device, or a closed one the server has not let go of yet', sdNone: 'Nothing open on this device',
  sdMyIp: 'This device\'s internet address', sdStop: 'Stop', sdRelease: 'Stop everything here and wait for the server',
  sdWaiting: 'Waiting for the server to let go… {s} s', sdFreed: 'The server released the connection', sdNotFreed: 'Still in use after 2 minutes: it is used by another device. Only your provider can end it from their panel.',
  sdNoIps: 'The server only tells subscribers how many connections are open, not where from — seeing other devices\' addresses or ending their connections is only possible in your provider\'s panel.',
  kMain: 'Playing', kDownload: 'Downloading', kRecord: 'Recording', kMulti: 'Multi-View',
  sdNet: 'Internet', sdReach: 'Server', sdLogin: 'Login', sdState: 'Subscription', sdConnStep: 'Free connections', sdAddr: 'Other addresses of the server',
  sdOk: 'OK', sdNoNet: 'This device has no internet', sdTimeout: 'The server does not answer (no reply in 15 s) — it may be down or busy', sdUnreach: 'The server cannot be reached — wrong address, server down, or blocked by your internet provider',
  sdHttp: 'The server answered with an error ({c})', sdNotXtream: 'Something answered, but not an IPTV server — the address may be wrong, or your internet provider shows its own page', sdAuth: 'Username or password not accepted (or the subscription was disabled)',
  sdStateBad: 'The server says the subscription is: {s}', sdFull: 'All {n} connection(s) are in use', sdFreeN: '{a} of {n} in use',
  sdTrying: 'Trying {u}', sdFound: 'Works at {u} — saved as the server address', sdNoAlt: 'No other working address found', sdAllGood: 'Everything works.', sdFixed: 'Fixed: the server address was changed to {u}',
  sdTip: 'Tip', sdFailWhy: 'Last check failed: {w}'
});
Object.assign(I18N.ar, {
  sdBtn: 'الاتصالات والفحص', sdConns: 'الاتصالات', sdCheck: 'فحص الاشتراك', sdRun: 'افحص دلوقتي', sdServer: 'السيرفر حاسب',
  sdThis: 'الجهاز ده', sdOther: 'جهاز تاني، أو اتصال اتقفل والسيرفر لسه ماسابهوش', sdNone: 'مفيش حاجة مفتوحة على الجهاز ده',
  sdMyIp: 'عنوان الإنترنت بتاع الجهاز ده', sdStop: 'إيقاف', sdRelease: 'وقّف كل حاجة هنا واستنى السيرفر',
  sdWaiting: 'مستني السيرفر يسيب الاتصال… {s} ث', sdFreed: 'السيرفر ساب الاتصال', sdNotFreed: 'لسه مستخدم بعد دقيقتين: يبقى جهاز تاني شغال عليه. اللي يقدر يقفله هو مزود الخدمة من لوحة التحكم بتاعته بس.',
  sdNoIps: 'السيرفر بيقول للمشترك عدد الاتصالات المفتوحة بس، مش منين — معرفة عناوين الأجهزة التانية أو قفل اتصالاتها متاح بس في لوحة تحكم مزود الخدمة.',
  kMain: 'تشغيل', kDownload: 'تحميل', kRecord: 'تسجيل', kMulti: 'عرض متعدد',
  sdNet: 'الإنترنت', sdReach: 'السيرفر', sdLogin: 'الدخول', sdState: 'الاشتراك', sdConnStep: 'الاتصالات الفاضية', sdAddr: 'عناوين تانية للسيرفر',
  sdOk: 'تمام', sdNoNet: 'الجهاز مش متصل بالإنترنت', sdTimeout: 'السيرفر مش بيرد (مفيش رد خلال 15 ثانية) — ممكن يكون واقع أو عليه ضغط', sdUnreach: 'مش قادر يوصل للسيرفر — العنوان غلط، أو السيرفر واقع، أو شركة الإنترنت حاجباه',
  sdHttp: 'السيرفر رد بخطأ ({c})', sdNotXtream: 'فيه حاجة ردت بس مش سيرفر IPTV — العنوان ممكن يكون غلط، أو شركة الإنترنت بتظهر صفحة بتاعتها', sdAuth: 'اسم المستخدم أو الباسورد مش مقبولين (أو الاشتراك اتوقف)',
  sdStateBad: 'السيرفر بيقول إن الاشتراك: {s}', sdFull: 'كل الاتصالات ({n}) مستخدمة', sdFreeN: '{a} من {n} مستخدم',
  sdTrying: 'بجرب {u}', sdFound: 'شغال على {u} — اتحفظ كعنوان للسيرفر', sdNoAlt: 'ملقتش عنوان تاني شغال', sdAllGood: 'كل حاجة شغالة.', sdFixed: 'اتصلحت: عنوان السيرفر اتغير لـ {u}',
  sdTip: 'نصيحة', sdFailWhy: 'آخر فحص فشل: {w}'
});

const SubDoctor = {
  kinds: { main: 'kMain', download: 'kDownload', record: 'kRecord', multiview: 'kMulti' },
  mine(pl) { const out = []; for (const [id, v] of Conn.streams) if (v.pl === pl) out.push(Object.assign({ id }, v)); return out; },
  stop(id) {
    try {
      if (id === 'main') { if (Player.open_) Player.close(); }
      else if (id.startsWith('dl:')) { const d = Downloads.list.find(x => x.id === id.slice(3)); if (d) Downloads.pause(d); }
      else if (id.startsWith('rec:')) { const r = Recorder.list.find(x => x.id === id.slice(4)); if (r) Recorder.stop(r); }
      else if (id.startsWith('mv')) { MultiView.stop(+id.slice(2)); if (App.section === 'multiview') App.render(); }
    } catch (e) { console.warn('stop', e); }
    Conn.close(id);
  },
  // a request with a hard time limit (the app's native HTTP does not always honour abort)
  async probe(url, ms = 15000) {
    const t0 = Date.now();
    const timer = new Promise(res => setTimeout(() => res({ err: 'timeout' }), ms));
    const go = (async () => {
      try { const r = await fetch(url, { cache: 'no-store' }); const txt = await r.text(); let json = null; try { json = JSON.parse(txt); } catch {}
        return { status: r.status, ok: r.ok, json, ms: Date.now() - t0 }; }
      catch (e) { return { err: 'network', msg: String(e && e.message || e) }; }
    })();
    return Promise.race([go, timer]);
  },
  async myIp() {
    if (this._ip && Date.now() - this._ipT < 300000) return this._ip;
    for (const u of ['https://ipwho.is/', 'https://api.ipify.org?format=json']) { const r = await this.probe(u, 8000); if (r.json && r.json.ip) { this._ip = r.json.ip; this._ipT = Date.now(); return r.json.ip; } }
    return null;
  },
  // turn one answer of player_api.php into a verdict
  judge(r) {
    if (r.err === 'timeout') return { bad: t('sdTimeout'), why: 'timeout' };
    if (r.err) return { bad: t('sdUnreach'), why: 'unreach' };
    if (!r.ok) return { bad: t('sdHttp', { c: r.status }), why: 'http' };
    const u = r.json && r.json.user_info;
    if (!u) return { bad: t('sdNotXtream'), why: 'notxtream' };
    if (+u.auth === 0) return { bad: t('sdAuth'), why: 'auth' };
    return { u, si: r.json.server_info || {} };
  },
  // other addresses the same server may answer on: http/https, the usual Xtream ports, and what the server itself announced
  candidates(base, si) {
    let u; try { u = new URL(base); } catch { return []; }
    const host = u.hostname, out = [], add = x => { x = x.replace(/\/+$/, ''); if (x !== base && !out.includes(x)) out.push(x); };
    if (si && si.url) {
      const h2 = String(si.url).replace(/^https?:\/\//, '').replace(/\/.*$/, '');
      if (si.server_protocol === 'https' && si.https_port) add('https://' + h2 + ':' + si.https_port);
      if (si.port) add('http://' + h2 + ':' + si.port);
    }
    add((u.protocol === 'http:' ? 'https://' : 'http://') + u.host);
    for (const port of ['', '80', '8080', '25461', '8000', '8880', '2095', '2082']) add('http://' + host + (port && port !== '80' ? ':' + port : ''));
    add('https://' + host);
    return out.slice(0, 9);
  },
  /* the check: step(key, state, text) is called as it goes; returns { fixed?: url } */
  async diagnose(p, step) {
    const prov = Playlists.provider(p.id); const res = {};
    step('net', 'run');
    const ip = await this.myIp();
    if (!ip) { const g = await this.probe('https://www.gstatic.com/generate_204', 8000); if (g.err) { step('net', 'bad', t('sdNoNet')); return res; } }
    step('net', 'ok', ip ? t('sdMyIp') + ': ' + ip : t('sdOk'));
    step('reach', 'run');
    let r = await this.probe(prov.api(''), 15000), v = this.judge(r);
    if (v.why === 'timeout' || v.why === 'unreach' || v.why === 'http' || v.why === 'notxtream') {
      step('reach', 'bad', v.bad);
      // maybe the server moved to another port / https: look for an address that logs in
      const si = (Accounts.get(p.id) || {}).si;
      const list = this.candidates(prov.base, si); let found = null;
      step('addr', 'run');
      for (const base of list) {
        step('addr', 'run', t('sdTrying', { u: base }));
        const pr = new XtreamProvider(Object.assign({}, p, { server: base }));
        const rr = await this.probe(pr.api(''), 8000), vv = this.judge(rr);
        if (vv.u) { found = base; r = rr; v = vv; break; }
      }
      if (!found) { step('addr', 'bad', t('sdNoAlt')); return res; }
      Playlists.update(p.id, { server: found }); res.fixed = found;
      step('addr', 'ok', t('sdFound', { u: found }));
    } else step('reach', 'ok', r.ms != null ? r.ms + ' ms' : t('sdOk'));
    step('login', 'run');
    if (v.why === 'auth') { step('login', 'bad', v.bad); return res; }
    step('login', 'ok', t('sdOk'));
    const u = v.u, st = String(u.status || '');
    step('state', st && !/^active$/i.test(st) ? 'bad' : 'ok', st && !/^active$/i.test(st) ? t('sdStateBad', { s: st }) : (st || t('sdOk')));
    const max = +u.max_connections || 1, act = +u.active_cons || 0;
    step('conn', act >= max ? 'warn' : 'ok', act >= max ? t('sdFull', { n: max }) : t('sdFreeN', { a: act, n: max }));
    // remember the good answer (clears "Failed")
    const exp = u.exp_date ? +u.exp_date * 1000 : null;
    Accounts.set(p.id, { status: u.status, exp, max, active: act, created: u.created_at ? +u.created_at * 1000 : null, trial: u.is_trial === '1', formats: u.allowed_output_formats || [], tz: v.si.timezone, si: v.si });
    return res;
  },

  open(p) {
    const body = h('div', { class: 'sd' });
    let waitT = null;
    const m = UI.modal((p.name || p.username) + ' — ' + t('sdBtn'), body, { wide: true, onClose: () => clearTimeout(waitT) });
    // ---- connections ----
    const connBox = h('div', { class: 'sd-conns' });
    body.append(h('h4', { class: 'sd-h' }, t('sdConns')), connBox);
    const drawConns = () => {
      const a = Accounts.get(p.id) || {}, mine = this.mine(p.id);
      const max = a.max || 1, act = a.active != null ? a.active : null, others = act != null ? Math.max(0, act - mine.length) : 0;
      connBox.innerHTML = '';
      connBox.appendChild(h('div', { class: 'sd-count' }, t('sdServer') + ': ', h('b', {}, (act != null ? act : '—') + ' / ' + max)));
      const ipLine = h('small', { class: 'muted sd-ip' });
      connBox.appendChild(h('div', { class: 'sd-dev' }, h('div', { class: 'sd-dev-h' }, h('b', {}, t('sdThis')), ipLine)));
      this.myIp().then(ip => { if (ip) ipLine.textContent = ' · ' + ip; });
      if (!mine.length) connBox.appendChild(h('div', { class: 'sd-c muted' }, t('sdNone')));
      for (const c of mine) {
        const name = c.label || (c.id === 'main' && Player.item ? Player.item.name : '');
        connBox.appendChild(h('div', { class: 'sd-c' }, h('span', { class: 'sd-k' }, t(this.kinds[c.kind] || 'kMain')), h('span', { class: 'ellip' }, name || '—'),
          h('button', { class: 'btn sm danger', onclick: () => { this.stop(c.id); setTimeout(drawConns, 300); } }, t('sdStop'))));
      }
      for (let i = 0; i < others; i++) connBox.appendChild(h('div', { class: 'sd-c other' }, h('span', { class: 'sd-k' }, '#' + (i + 1)), h('span', {}, t('sdOther'))));
      connBox.appendChild(h('p', { class: 'muted small' }, t('sdNoIps')));
      if (others > 0 || mine.length) {
        const st = h('div', { class: 'muted small sd-wait' });
        const b = h('button', { class: 'btn sm', onclick: async () => {
          b.disabled = true; this.mine(p.id).forEach(c => this.stop(c.id));
          const t0 = Date.now();
          const tick = async () => {
            if (!m.back.isConnected) return;
            const s = Math.round((Date.now() - t0) / 1000); st.textContent = t('sdWaiting', { s });
            let a2 = null; try { a2 = await Accounts.refresh(p.id); } catch {}
            if (a2 && a2.active <= this.mine(p.id).length) { st.textContent = '✓ ' + t('sdFreed'); b.disabled = false; drawConns(); App.section === 'settings' && App.renderSettings(); return; }
            if (Date.now() - t0 > 120000) { st.textContent = t('sdNotFreed'); b.disabled = false; return; }
            waitT = setTimeout(tick, 10000);
          };
          tick();
        } }, t('sdRelease'));
        connBox.append(b, st);
      }
    };
    drawConns();
    // ---- check ----
    const steps = h('div', { class: 'sd-steps' });
    const run = h('button', { class: 'btn primary', html: ic('refresh') }, h('span', {}, t('sdRun')));
    const sum = h('div', { class: 'sd-sum' });
    body.append(h('h4', { class: 'sd-h' }, t('sdCheck')), steps, sum, h('div', { class: 'row gap' }, run));
    const lines = {};
    const label = { net: 'sdNet', reach: 'sdReach', addr: 'sdAddr', login: 'sdLogin', state: 'sdState', conn: 'sdConnStep' };
    const step = (k, state, text) => {
      let row = lines[k];
      if (!row) { row = lines[k] = h('div', { class: 'sd-s' }, h('i', { class: 'sd-dot' }), h('b', {}, t(label[k])), h('span', { class: 'sd-t' })); steps.appendChild(row); }
      row.dataset.st = state; $('.sd-t', row).textContent = text || (state === 'run' ? '…' : '');
    };
    const go = async () => {
      run.disabled = true; steps.innerHTML = ''; sum.textContent = ''; for (const k in lines) delete lines[k];
      let r = {}; try { r = await this.diagnose(Playlists.all().find(x => x.id === p.id) || p, step); } catch (e) { sum.textContent = String(e.message || e); }
      run.disabled = false;
      const bad = steps.querySelector('[data-st="bad"]');
      sum.textContent = r.fixed ? '✓ ' + t('sdFixed', { u: r.fixed }) : bad ? '' : '✓ ' + t('sdAllGood');
      drawConns();
      if (r.fixed) { App.data = null; App.loadCatalog && App.loadCatalog(true); }
      if (App.section === 'settings') App.renderSettings();
    };
    run.addEventListener('click', go);
    if ((Accounts.get(p.id) || {}).error) go();   // came here because it failed: start checking at once
  }
};
