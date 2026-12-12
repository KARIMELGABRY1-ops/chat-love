/* Chat Love - private two-person chat */
(() => {
  'use strict';

  const API_BASE = localStorage.getItem('cl.api') || 'https://chat-love.gabaly-platform.workers.dev';
  const LS_TOKEN = 'cl.token';
  const MAX_UPLOAD = 8 * 1024 * 1024;

  const $ = (s, r = document) => r.querySelector(s);
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };

  const SVG_TICK = '<svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L20 6.5"/></svg>';
  const SVG_TICKS = '<svg viewBox="0 0 24 24"><path d="M2 12.5l4.2 4.2L15 6.5"/><path d="M9 16.7L10.3 18 22 6.5"/></svg>';
  const SVG_PLAY = '<svg viewBox="0 0 24 24"><path d="M7 4l12 8-12 8z"/></svg>';
  const SVG_PAUSE = '<svg viewBox="0 0 24 24"><path d="M7 4h4v16H7zM13 4h4v16h-4z"/></svg>';

  const S = {
    token: localStorage.getItem(LS_TOKEN) || '',
    me: null,
    other: null,
    online: [],
    msgs: [],
    byId: new Map(),
    ws: null,
    wsOpen: false,
    retry: 0,
    hb: null,
    lastReadId: 0,
    otherReadId: 0,
    typingSentAt: 0,
    typingStop: null,
    peerTypingTimer: null,
    tmp: 0,
    unread: 0,
    registrationOpen: false,
    replyTo: null,
    pinBottom: true,
    caret: 0,
    theme: localStorage.getItem('cl.theme') || 'light',
    wall: localStorage.getItem('cl.wall') || '0'
  };

  /* ---------------- api ---------------- */
  async function api(path, { method = 'GET', body, raw, contentType } = {}) {
    const headers = {};
    if (S.token) headers.Authorization = 'Bearer ' + S.token;
    let payload;
    if (raw !== undefined) {
      payload = raw;
      if (contentType) headers['Content-Type'] = contentType;
    } else if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    const maxWait = path === '/api/login' || (path === '/api/state' && !S.me) ? 12000 : 0;
    const controller = maxWait ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), maxWait) : null;
    let res;
    try {
      res = await fetch(API_BASE + path, { method, headers, body: payload, signal: controller?.signal });
    } finally { if (timer) clearTimeout(timer); }
    if (res.status === 401 && S.token && path !== '/api/login') {
      signOut(true);
      throw Object.assign(new Error('auth'), {code:'auth', status:401});
    }
    if (!res.ok) {
      let data = {};
      try { data = await res.json(); } catch {}
      throw Object.assign(new Error(data.error || 'http'), { code: data.error, status: res.status });
    }
    const ct = res.headers.get('content-type') || '';
    return ct.includes('application/json') ? res.json() : res;
  }

  /* ---------------- format ---------------- */
  const timeFmt = new Intl.DateTimeFormat('ar-EG-u-nu-latn', { hour: 'numeric', minute: '2-digit' });
  const dayFmt = new Intl.DateTimeFormat('ar-EG-u-nu-latn', { weekday: 'long', day: 'numeric', month: 'long' });
  function timeText(ts) { return timeFmt.format(new Date(ts)); }
  function dayKey(ts) { const d = new Date(ts); return d.getFullYear() + '-' + d.getMonth() + '-' + d.getDate(); }
  function dayText(ts) {
    const now = new Date();
    const d = new Date(ts);
    const startOf = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    const diff = Math.round((startOf(now) - startOf(d)) / 86400000);
    if (diff === 0) return 'النهاردة';
    if (diff === 1) return 'امبارح';
    return dayFmt.format(d);
  }
  function durText(sec) {
    const s = Math.max(0, Math.round(sec || 0));
    return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  }
  function toast(msg, ms = 2600) {
    const t = $('#toast');
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toast._id);
    toast._id = setTimeout(() => (t.hidden = true), ms);
  }

  /* ---------------- media cache ---------------- */
  const mediaCache = new Map();
  function mediaURL(id) {
    if (mediaCache.has(id)) return mediaCache.get(id);
    const p = api('/api/media/' + encodeURIComponent(id))
      .then((r) => r.blob())
      .then((b) => URL.createObjectURL(b))
      .catch(() => null);
    mediaCache.set(id, p);
    return p;
  }
  const avatarCache = new Map();
  function avatarURL(slot, force) {
    if (!force && avatarCache.has(slot)) return avatarCache.get(slot);
    const p = api('/api/avatar/' + slot)
      .then((r) => (r.ok ? r.blob() : null))
      .then((b) => (b ? URL.createObjectURL(b) : null))
      .catch(() => null);
    avatarCache.set(slot, p);
    return p;
  }

  /* ---------------- auth ---------------- */
  function authMsg(text) { $('#auth-msg').textContent = text || ''; }

  function showAuth(mode) {
    $('#chat-view').hidden = true;
    $('#auth-view').hidden = false;
    const reg = mode === 'register';
    $('#login-form').hidden = reg;
    $('#register-form').hidden = !reg;
    $('#toggle-mode').textContent = reg ? 'عندي حساب بالفعل' : 'معايا كود دعوة';
    if (!S.registrationOpen && !reg) $('#toggle-mode').hidden = true;
    else $('#toggle-mode').hidden = false;
    authMsg('');
  }

  async function boot() {
    applyTheme();
    try {
      const info = await api('/api/info');
      S.registrationOpen = !!info.open;
    } catch {}
    if (S.token) {
      try {
        const st = await api('/api/state');
        enterChat(st);
        return;
      } catch (e) {
        if (e.code !== 'auth') {
          showAuth('login');
          authMsg('مش قادرين نفتح الشات دلوقتي. اتأكدي إن النت شغال وحمّلي الصفحة تاني.');
          return;
        }
      }
    }
    showAuth(S.registrationOpen ? 'register' : 'login');
  }

  async function doLogin(e) {
    e.preventDefault();
    const handle = $('#login-handle').value.trim();
    const pass = $('#login-pass').value;
    if (!handle || !pass) return;
    const btn = $('#login-form button');
    btn.disabled = true;
    authMsg('جاري تسجيل الدخول…');
    let passwordAccepted = false;
    try {
      const { token } = await api('/api/login', { method: 'POST', body: { handle, password: pass } });
      passwordAccepted = true;
      S.token = token;
      localStorage.setItem(LS_TOKEN, token);
      idbSet('token', token);
      const st = await api('/api/state');
      enterChat(st);
    } catch (err) {
      if (passwordAccepted) authMsg('بيانات الدخول اتقبلت، بس الشات مفتحش. جرّبي تعملي تحديث للصفحة.');
      else if (err.status === 401 && err.code === 'bad') authMsg('الاسم أو الباسورد غلط');
      else if (err.status === 429) authMsg('محاولات كتير. استني شوية قبل ما تجرّبي تاني.');
      else if (err.status >= 500) authMsg('في مشكلة مؤقتة في الموقع. جرّبي تاني بعد شوية.');
      else authMsg('مش قادرين نوصل للموقع. اتأكدي إن النت شغال وجرّبي تاني.');
    } finally {
      btn.disabled = false;
    }
  }

  async function doRegister(e) {
    e.preventDefault();
    const handle = $('#reg-handle').value.trim();
    const code = $('#reg-code').value.trim();
    const pass = $('#reg-pass').value;
    const btn = $('#register-form button');
    btn.disabled = true;
    authMsg('');
    try {
      const { token } = await api('/api/register', { method: 'POST', body: { handle, code, password: pass } });
      S.token = token;
      localStorage.setItem(LS_TOKEN, token);
      idbSet('token', token);
      const st = await api('/api/state');
      enterChat(st);
      toast('أهلاً بيك 🤍');
    } catch (err) {
      const map = {
        code: 'الكود مش صح',
        code_used: 'الكود ده اتستخدم قبل كده',
        closed: 'الحسابين اتسجلوا خلاص، مفيش مكان تالت',
        handle_taken: 'الاسم ده محجوز',
        fields: 'كمّل البيانات (الباسورد 6 حروف على الأقل)',
        rate: 'محاولات كتير، استنى شوية'
      };
      authMsg(map[err.code] || 'حصلت مشكلة، جرّب تاني');
    } finally {
      btn.disabled = false;
    }
  }

  function enterChat(st) {
    S.me = st.me;
    S.other = st.other;
    S.online = st.online || [];
    S.lastReadId = st.last_read_id || 0;
    S.otherReadId = st.other_last_read_id || 0;
    $('#auth-view').hidden = true;
    $('#chat-view').hidden = false;
    paintPeer();
    paintMe();
    setPresence();
    S.vapid = st.vapid || null;
    idbSet('token', S.token);
    if ('Notification' in window && Notification.permission === 'granted') syncSubscription(true);
    loadMessages().then(() => {
      connect();
      markRead();
      checkMissedCalls();
    });
  }

  function signOut(silent) {
    pttStop();
    if (!silent && S.token) api('/api/logout', { method: 'POST' }).catch(() => {});
    S.token = '';
    localStorage.removeItem(LS_TOKEN);
    if (S.ws) { try { S.ws.close(); } catch {} }
    S.ws = null;
    S.msgs = [];
    S.byId.clear();
    $('#messages-inner').innerHTML = '';
    showAuth('login');
    if (!silent) toast('خرجت من الحساب');
  }

  /* ---------------- header ---------------- */
  function initial(name) { return (name || '؟').trim().charAt(0); }

  function paintPeer() {
    const name = S.other ? S.other.display : 'لسه مسجلش';
    $('#peer-name').textContent = name;
    const av = $('#peer-avatar');
    av.textContent = initial(name);
    if (S.other && S.other.avatar_id) {
      avatarURL(S.other.slot, true).then((u) => {
        if (!u) return;
        av.style.backgroundImage = 'url(' + u + ')';
        av.style.backgroundSize = 'cover';
        av.style.backgroundPosition = 'center';
        av.textContent = '';
      });
    } else {
      av.style.backgroundImage = '';
      av.textContent = initial(name);
    }
    const ca = $('#call-avatar');
    ca.textContent = initial(name);
    ca.style.backgroundImage = '';
    if (S.other && S.other.avatar_id) {
      avatarURL(S.other.slot, false).then((u) => {
        if (!u) return;
        ca.style.backgroundImage = 'url(' + u + ')';
        ca.style.backgroundSize = 'cover';
        ca.style.backgroundPosition = 'center';
        ca.textContent = '';
      });
    }
    $('#call-name').textContent = name;
  }

  function paintMe() {
    const av = $('#set-avatar');
    if (!av) return;
    const name = S.me ? S.me.display : '';
    av.textContent = initial(name);
    if (S.me && S.me.avatar_id) {
      avatarURL(S.me.slot, true).then((u) => {
        if (!u) return;
        av.style.backgroundImage = 'url(' + u + ')';
        av.style.backgroundSize = 'cover';
        av.style.backgroundPosition = 'center';
        av.textContent = '';
      });
    } else {
      av.style.backgroundImage = '';
      av.textContent = initial(name);
    }
  }

  function setPresence() {
    const on = S.other && S.online.includes(S.other.slot);
    const n = $('#peer-status');
    n.classList.toggle('online', !!on);
    n.textContent = on ? 'متصل دلوقتي' : (S.other ? 'مش متصل' : 'لسه مسجلش');
  }

  /* ---------------- messages ---------------- */
  async function loadMessages() {
    try {
      const { messages } = await api('/api/messages?limit=50');
      S.msgs = [];
      S.byId.clear();
      $('#messages-inner').innerHTML = '';
      if (!messages.length) {
        const empty = el('div', 'empty');
        empty.append(el('div', 'big', 'لسه مفيش كلام'));
        empty.append(el('div', 'small', 'ابعت أول رسالة، والباقي هييجي لوحده.'));
        $('#messages-inner').append(empty);
        return;
      }
      let unreadShown = false;
      const inner = $('#messages-inner');
      for (const m of messages) {
        const node = addMessage(m, false);
        if (!unreadShown && S.lastReadId && m.id > S.lastReadId && m.slot !== S.me.slot) {
          const d = unreadDivider();
          if (node && node._node) inner.insertBefore(d, node._node);
          else inner.append(d);
          unreadShown = true;
        }
      }
      scrollToBottom(true);
      ackIncoming(messages);
    } catch (e) {
      toast('مش قادر يجيب الرسايل');
    }
  }

  function ackIncoming(list) {
    const ids = list.filter((m) => m.slot !== S.me.slot && !m.delivered_at).map((m) => m.id);
    if (ids.length) wsSend({ type: 'delivered', ids });
  }

  function daySep(ts) {
    const d = el('div', 'day');
    d.append(el('span', null, dayText(ts)));
    return d;
  }
  function unreadDivider() {
    const d = el('div', 'unread');
    d.append(el('span', null, 'رسايل جديدة'));
    return d;
  }

  function addMessage(m, animate, skipDay) {
    if (S.byId.has(m.id)) return S.byId.get(m.id);
    const prev = S.msgs[S.msgs.length - 1];
    S.msgs.push(m);
    S.byId.set(m.id, m);
    const node = messageNode(m);
    m._node = node;
    const inner = $('#messages-inner');
    const emptyNode = inner.querySelector('.empty');
    if (emptyNode) emptyNode.remove();
    const stick = nearBottom();
    if (!skipDay && (!prev || dayKey(prev.created_at) !== dayKey(m.created_at))) {
      inner.append(daySep(m.created_at));
    }
    inner.append(node);
    if (animate !== false && stick) scrollToBottom();
    return m;
  }

  function nearBottom() {
    const box = $('#messages');
    return box.scrollHeight - box.scrollTop - box.clientHeight < 140;
  }
  function scrollToBottom(instant) {
    S.pinBottom = true;
    const box = $('#messages');
    if (instant) box.style.scrollBehavior = 'auto';
    box.scrollTop = box.scrollHeight;
    if (instant) requestAnimationFrame(() => (box.style.scrollBehavior = ''));
  }

  function ticksNode(m) {
    const own = m.slot === S.me.slot;
    if (!own) return null;
    const read = S.otherReadId >= m.id;
    const delivered = read || !!m.delivered_at;
    const span = el('span', 'ticks' + (read ? ' read' : ''));
    span.innerHTML = delivered ? SVG_TICKS : SVG_TICK;
    return span;
  }

  const SVG_CALL = '<svg viewBox="0 0 24 24"><path d="M6.6 10.8a15.5 15.5 0 0 0 6.6 6.6l2.2-2.2a1 1 0 0 1 1-.25 11.4 11.4 0 0 0 3.6.58 1 1 0 0 1 1 1V20a1 1 0 0 1-1 1A17 17 0 0 1 3 4a1 1 0 0 1 1-1h3.5a1 1 0 0 1 1 1 11.4 11.4 0 0 0 .58 3.6 1 1 0 0 1-.25 1z"/></svg>';

  function callInfo(m) {
    try { return JSON.parse(m.body || '{}') || {}; } catch { return {}; }
  }

  function messageNode(m) {
    const own = m.slot === S.me.slot;
    const row = el('div', 'row ' + (own ? 'own' : 'other'));
    const bubble = el('div', 'bubble');
    if (m.pending) bubble.classList.add('pending');

    if (m.kind === 'call') {
      row.className = 'row systemrow';
      const info = callInfo(m);
      const card = el('div', 'call-log ' + (info.s === 'ended' ? 'ok' : 'missed'));
      const icon = el('span', 'cl-icon');
      icon.innerHTML = SVG_CALL;
      card.append(icon);
      card.append(el('span', 'cl-label', info.s === 'ended' ? 'مكالمة صوتية' : info.s === 'declined' ? 'مكالمة مرفوضة' : 'مكالمة فائتة'));
      if (info.s === 'ended' && info.d) card.append(el('span', 'cl-dur', durText(info.d)));
      card.append(el('span', 'cl-time', timeText(m.created_at)));
      row.append(card);
      return row;
    }

    if (m.deleted) {
      bubble.classList.add('deleted');
      bubble.append(el('span', 'txt', own ? 'إنت مسحت الرسالة دي' : 'الرسالة دي اتمسحت'));
      row.append(bubble);
      return row;
    }

    if (m.reply_to) {
      const q = findMsg(m.reply_to);
      const quote = el('div', 'quote');
      quote.append(el('span', 'q-name', q ? (q.slot === S.me.slot ? 'إنت' : (S.other ? S.other.display : '')) : ''));
      quote.append(el('span', 'q-text', q ? snippet(q) : 'الرسالة الأصلية مش موجودة'));
      if (q) quote.addEventListener('click', (e) => { e.stopPropagation(); jumpTo(q.id); });
      bubble.append(quote);
    }

    if (m.kind === 'text') {
      bubble.append(el('span', 'txt', m.body || ''));
    } else if (m.kind === 'image') {
      bubble.classList.add('media');
      const img = el('img', 'photo');
      img.alt = 'صورة';
      img.decoding = 'async';
      bubble.append(img);
      mediaURL(m.media_id).then((u) => { if (u) img.src = u; });
      img.addEventListener('click', () => openLightbox(m));
    } else if (m.kind === 'video') {
      bubble.classList.add('media');
      const v = el('video', 'clip');
      v.controls = true;
      v.playsInline = true;
      v.preload = 'metadata';
      bubble.append(v);
      mediaURL(m.media_id).then((u) => { if (u) v.src = u; });
    } else if (m.kind === 'sticker') {
      row.classList.add('stickerrow');
      const img = el('img', 'stickerimg');
      img.alt = 'ستيكر';
      img.src = 'assets/stickers/' + m.body;
      bubble.append(img);
    } else if (m.kind === 'voice') {
      bubble.append(voiceNode(m, own));
      mediaURL(m.media_id);
    } else if (m.kind === 'doc') {
      bubble.classList.add('doc');
      const a = el('a', 'doc-row');
      a.href = '#';
      a.append(el('span', 'doc-icon', '📄'));
      const meta2 = el('div', 'doc-meta');
      meta2.append(el('span', 'doc-name', m.body || 'ملف'));
      meta2.append(el('span', 'doc-sub', 'دوس تفتحه'));
      a.append(meta2);
      a.addEventListener('click', (e) => { e.preventDefault(); openMediaFile(m); });
      bubble.append(a);
    } else if (m.kind === 'location') {
      bubble.classList.add('loc');
      const parts = String(m.body || '').split(',');
      const lat = parts[0], lng = parts[1];
      const card = el('div', 'loc-card');
      card.append(el('div', 'loc-pin', '📍'));
      const txt = el('div', 'loc-text');
      txt.append(el('div', 'loc-title', 'الموقع اللي أنا فيه'));
      txt.append(el('div', 'loc-sub', 'افتح الخريطة تشوفه'));
      card.append(txt);
      const link = el('a', 'loc-open', 'الخريطة');
      link.href = 'https://maps.google.com/?q=' + lat + ',' + lng;
      link.target = '_blank';
      link.rel = 'noreferrer';
      card.append(link);
      bubble.append(card);
    }

    const meta = el('div', 'meta');
    meta.append(el('span', null, m.pending ? '…' : timeText(m.created_at)));
    if (m.edited_at) meta.append(el('span', 'edited', 'اتعدلت'));
    const t = ticksNode(m);
    if (t) meta.append(t);
    bubble.append(meta);

    const rmap = m.reactions || {};
    const rkeys = Object.keys(rmap).filter((k) => rmap[k]);
    if (rkeys.length) {
      const bar = el('div', 'reactions');
      for (const k of rkeys) {
        const chip = el('span', 'chip', rmap[k]);
        if (String(S.me.slot) === k) chip.classList.add('mine');
        bar.append(chip);
      }
      bubble.append(bar);
    }

    row.append(bubble);
    if (!m.pending && typeof m.id === 'number') {
      bubble.addEventListener('contextmenu', (e) => { e.preventDefault(); openActions(m); });
      attachLongPress(bubble, () => openActions(m));
      attachSwipe(row, () => setReply(m));
    }
    return row;
  }

  function attachLongPress(node, fn) {
    let t = null, sx = 0, sy = 0, moved = false;
    node.addEventListener('touchstart', (e) => {
      const p = e.touches[0];
      sx = p.clientX; sy = p.clientY; moved = false;
      clearTimeout(t);
      t = setTimeout(() => { if (!moved) { try { navigator.vibrate && navigator.vibrate(12); } catch {} fn(); } }, 450);
    }, { passive: true });
    node.addEventListener('touchmove', (e) => {
      const p = e.touches[0];
      if (Math.abs(p.clientX - sx) > 10 || Math.abs(p.clientY - sy) > 10) { moved = true; clearTimeout(t); }
    }, { passive: true });
    node.addEventListener('touchend', () => clearTimeout(t));
    node.addEventListener('touchcancel', () => clearTimeout(t));
  }

  function attachSwipe(row, fn) {
    let sx = 0, sy = 0, active = false, fired = false;
    row.addEventListener('touchstart', (e) => {
      const p = e.touches[0];
      sx = p.clientX; sy = p.clientY; active = true; fired = false;
    }, { passive: true });
    row.addEventListener('touchmove', (e) => {
      if (!active || fired) return;
      const p = e.touches[0];
      const dx = p.clientX - sx, dy = p.clientY - sy;
      if (Math.abs(dy) > Math.abs(dx) + 6) return;
      if (Math.abs(dx) > 58) {
        fired = true; active = false;
        try { navigator.vibrate && navigator.vibrate(10); } catch {}
        fn();
      }
    }, { passive: true });
    row.addEventListener('touchend', () => { active = false; });
  }

  let currentAudio = null;
  function voiceNode(m, own) {
    const wrap = el('div', 'voice');
    const btn = el('button');
    btn.type = 'button';
    btn.innerHTML = SVG_PLAY;
    const bar = el('div', 'bar');
    const fill = el('i');
    bar.append(fill);
    const dur = el('span', 'dur', durText(m.duration || 0));
    const spd = el('button', 'speed');
    spd.type = 'button';
    spd.textContent = '1×';
    wrap.append(btn, bar, dur, spd);

    let audio = null;
    let raf = null;
    let rate = 1;
    let ready = null;

    const ensure = () => {
      if (ready) return ready;
      ready = (async () => {
        const u = await mediaURL(m.media_id);
        if (!u) return null;
        audio = new Audio(u);
        audio.preload = 'auto';
        audio.playbackRate = rate;
        audio.addEventListener('ended', () => {
          btn.innerHTML = SVG_PLAY;
          fill.style.width = '0%';
          if (raf) cancelAnimationFrame(raf);
        });
        audio.addEventListener('pause', () => { btn.innerHTML = SVG_PLAY; });
        audio.addEventListener('play', () => { btn.innerHTML = SVG_PAUSE; tick(); });
        audio.addEventListener('loadedmetadata', paint);
        audio.addEventListener('timeupdate', paint);
        return audio;
      })();
      return ready;
    };

    const total = () => (audio && isFinite(audio.duration) && audio.duration ? audio.duration : m.duration || 0);

    const paint = () => {
      if (!audio) return;
      const d = total() || 1;
      const pct = Math.min(100, (audio.currentTime / d) * 100);
      fill.style.width = pct + '%';
      dur.textContent = audio.currentTime > 0.4 ? durText(audio.currentTime) + ' / ' + durText(d) : durText(m.duration || d);
    };

    const tick = () => {
      if (!audio) return;
      paint();
      if (!audio.paused) raf = requestAnimationFrame(tick);
    };

    btn.addEventListener('click', async () => {
      const a = await ensure();
      if (!a) return toast('الصوت مش متاح');
      if (a.paused) {
        if (currentAudio && currentAudio !== a) { try { currentAudio.pause(); } catch {} }
        currentAudio = a;
        a.play().catch(() => toast('مش قادر يشغل الصوت'));
      } else {
        a.pause();
      }
    });

    spd.addEventListener('click', async (e) => {
      e.stopPropagation();
      const a = await ensure();
      if (!a) return;
      rate = rate === 1 ? 1.5 : rate === 1.5 ? 2 : 1;
      a.playbackRate = rate;
      spd.textContent = rate === 2 ? '2×' : rate === 1.5 ? '1.5×' : '1×';
      spd.classList.toggle('on', rate !== 1);
    });

    const seek = async (clientX) => {
      const a = await ensure();
      if (!a) return;
      const r = bar.getBoundingClientRect();
      let ratio = (r.right - clientX) / r.width;
      ratio = Math.max(0, Math.min(1, ratio));
      const d = total();
      if (d) { a.currentTime = ratio * d; paint(); }
    };

    let dragging = false;
    bar.addEventListener('pointerdown', async (e) => {
      e.preventDefault();
      dragging = true;
      try { bar.setPointerCapture(e.pointerId); } catch {}
      await seek(e.clientX);
    });
    bar.addEventListener('pointermove', (e) => { if (dragging) seek(e.clientX); });
    bar.addEventListener('pointerup', () => { dragging = false; });
    bar.addEventListener('pointercancel', () => { dragging = false; });

    return wrap;
  }

  const EXT_BY_MIME = {
    'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/heic': 'heic',
    'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov',
    'audio/webm': 'webm', 'audio/ogg': 'ogg', 'audio/mp4': 'm4a', 'audio/mpeg': 'mp3', 'audio/aac': 'aac', 'audio/x-m4a': 'm4a',
    'application/pdf': 'pdf', 'text/plain': 'txt', 'text/csv': 'csv',
    'application/msword': 'doc', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
    'application/vnd.ms-excel': 'xls', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
    'application/vnd.ms-powerpoint': 'ppt', 'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
    'application/zip': 'zip'
  };

  function safeName(s) {
    return String(s || '').replace(/[\\/:*?"<>|\n\r\t]+/g, '_').trim().slice(0, 70);
  }

  function fileNameFor(m) {
    const mime = String(m.media_mime || '').split(';')[0];
    const ext = EXT_BY_MIME[mime] || 'bin';
    if (m.kind === 'doc' && m.body) {
      const n = safeName(m.body) || 'ملف';
      return /\.[a-z0-9]{2,5}$/i.test(n) ? n : n + '.' + ext;
    }
    const stamp = new Date(m.created_at).toISOString().slice(0, 10);
    const kind = m.kind === 'video' ? 'video' : m.kind === 'voice' ? 'voice' : 'photo';
    return 'chat-love-' + kind + '-' + stamp + '-' + m.id + '.' + ext;
  }

  async function saveMedia(m) {
    if (!m || !m.media_id) return toast('الملف مش متاح');
    const u = await mediaURL(m.media_id);
    if (!u) return toast('الملف مش متاح');
    const name = fileNameFor(m);
    const type = m.media_mime || 'application/octet-stream';
    try {
      const blob = await fetch(u).then((r) => r.blob());
      const file = new File([blob], name, { type });
      if (isIOS() && navigator.canShare && navigator.canShare({ files: [file] })) {
        try {
          await navigator.share({ files: [file] });
          return;
        } catch (e) {
          if (e && e.name === 'AbortError') return;
        }
      }
      const url = URL.createObjectURL(file);
      const a = el('a');
      a.href = url;
      a.download = name;
      a.rel = 'noopener';
      document.body.append(a);
      a.click();
      setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 8000);
      toast('اتحفظ في التنزيلات', 2400);
    } catch (e) {
      if (e && (e.name === 'AbortError' || e.name === 'NotAllowedError')) return;
      toast('مش قادر ينزّل الملف، جرّب تفتحه وتحفظه من هناك');
    }
  }

  async function openLightbox(m) {
    if (!m || !m.media_id) return;
    const u = await mediaURL(m.media_id);
    if (!u) return toast('الملف مش متاح');
    const box = el('div', 'lightbox');
    const bar = el('div', 'lb-bar');
    const save = el('button', 'lb-btn', 'حفظ');
    save.type = 'button';
    save.addEventListener('click', (e) => { e.stopPropagation(); saveMedia(m); });
    const close = el('button', 'lb-btn lb-x', '✕');
    close.type = 'button';
    close.addEventListener('click', (e) => { e.stopPropagation(); box.remove(); });
    bar.append(save, close);
    let media;
    if (m.kind === 'video') {
      media = el('video');
      media.src = u;
      media.controls = true;
      media.playsInline = true;
      media.autoplay = true;
    } else {
      media = el('img');
      media.src = u;
      media.alt = 'صورة';
    }
    media.className = 'lb-media';
    media.addEventListener('click', (e) => e.stopPropagation());
    box.append(bar, media);
    box.append(el('div', 'lb-name', fileNameFor(m)));
    box.addEventListener('click', () => box.remove());
    document.body.append(box);
  }

  const ptt = { id: null, mode: 'idle', stream:null, recorder:null, url:null, timer:null, expiry:null, box:null };
  const pttTypes = ['audio/webm;codecs=opus','audio/mp4'];
  function pttTell(action) { if (ptt.id) wsSend({type:'ptt', action, id:ptt.id}); }
  function pttDuplexStop() {
    ptt.duplexStream?.getTracks().forEach(t=>t.stop());
    ptt.duplexNode?.disconnect();
    if (ptt.duplexContext && ptt.duplexContext.state !== 'closed') ptt.duplexContext.close().catch(()=>{});
    Object.assign(ptt,{duplexStream:null,duplexNode:null,duplexContext:null,clips:false});
  }
  function pttUseClips(send) {
    if (ptt.mode !== 'active') return;
    pttDuplexStop(); ptt.clips=true;
    for (const sel of ['#ptt-live','#ptt-slow']) { const b=$(sel); if (b) b.hidden=true; }
    $('#ptt-talk').hidden=false;
    pttText('وضع الكلام بالدور. المقطع بيوصل بعد ما تخلص الكلام.');
    if (send) pttTell('slow');
  }
  async function pttDuplexStart() {
    const b=$('#ptt-live');
    if (ptt.mode !== 'active' || !b || ptt.duplexContext || ptt.clips) return;
    const id=ptt.id;
    let ctx, stream;
    b.disabled=true;
    try {
      ctx = new AudioContext({latencyHint:'interactive'});
      ptt.duplexContext=ctx;
      await ctx.resume();
      await ctx.audioWorklet.addModule(new URL('audio-worklet.js?v=18',document.baseURI));
      stream=await getMic();
      if (ptt.id!==id || ptt.clips || ctx.state==='closed') throw new Error('cancel');
      ptt.duplexStream=stream;
      const node=new AudioWorkletNode(ctx,'chat-audio',{outputChannelCount:[1]});
      ptt.duplexNode=node;
      ctx.createMediaStreamSource(stream).connect(node).connect(ctx.destination);
      let loss=0, start=performance.now();
      node.port.onmessage=({data})=>{
        if (ptt.id!==id || ptt.clips) return;
        const now=performance.now();
        if (now-start>3000){start=now;loss=0;}
        if (data==='gap') loss++;
        else if (data==='playout' && loss===0) pttText('الصوت شغال في الاتجاهين.');
        if (data instanceof Uint8Array && S.wsOpen) {
          if (S.ws.bufferedAmount < 1440) S.ws.send(data);
          else loss++;
        }
        if(loss>=4){loss=0;pttText('الصوت بيقطع. جرّبوا «اتكلموا بالدور» لو المشكلة مكملة.');}
      };
      pttText('الميكروفون شغال. مستني الصوت من الجهاز التاني…');
      b.hidden=true;
    } catch {
      stream?.getTracks().forEach(t=>t.stop());
      if(ctx&&ctx.state!=='closed')ctx.close().catch(()=>{});
      if(ptt.id===id&&!ptt.clips){pttDuplexStop();b.disabled=false;pttText('الصوت المباشر مش متاح هنا. جرّبوا «اتكلموا بالدور».');}
    }
  }

  function pttStop(notify = true) {
    if (notify) pttTell('end');
    clearTimeout(ptt.timer);
    clearTimeout(ptt.expiry);
    ptt.id = null;
    if (ptt.recorder?.state === 'recording') { try { ptt.recorder.stop(); } catch {} }
    pttDuplexStop();
    ptt.stream?.getTracks().forEach(t => t.stop());
    if (ptt.url) URL.revokeObjectURL(ptt.url);
    ptt.box?.remove();
    Object.assign(ptt,{mode:'idle',stream:null,recorder:null,url:null,box:null});
  }
  function pttText(s) { if (ptt.box) ptt.box.querySelector('.ptt-status').textContent = s; }
  function pttPaint(mode) {
    ptt.mode = mode;
    ptt.box = sheet('ptt-panel',(body, box) => {
      body.append(el('h3','sheet-h','الصوت عبر الشات'));
      body.append(el('p','sheet-note','تقدروا تتكلموا وتسمعوا بعض في نفس الوقت. لو النت ضعيف، جرّبوا الكلام بالدور. افتحوا الشات على الجهازين.'));
      const status = el('p','ptt-status'); status.setAttribute('role','status'); body.append(status);
      function button(label, fn, cls, id) {
        const b = el('button',cls,label); b.type = 'button'; b.id = id;
        b.addEventListener('click',fn); body.append(b); return b;
      }
      if (mode === 'incoming') button('اقبل', () => pttTell('accept'),'btn-primary','ptt-accept');
      if (mode === 'active') {
        button('شغّل الصوت',pttDuplexStart,'btn-primary','ptt-live');
        const clips=button('اتكلموا بالدور', () => pttUseClips(true),'btn-soft','ptt-slow');
        const talk=button('ابدأ الكلام',pttCapture,'btn-primary','ptt-talk'); talk.hidden=true;
        const audio = el('audio','ptt-player'); audio.id = 'ptt-play'; audio.controls = true; audio.hidden = true;
        audio.addEventListener('ended', () => pttText('جاهز. اتكلموا بالدور.'));
        body.append(audio);
      }
      button('اقفل', () => pttStop(),'btn-soft','ptt-close');
      box.querySelector('.sheet-backdrop').addEventListener('click',() => pttStop());
    });
    pttText(mode === 'incoming' ? 'الطرف التاني طالب يفتح الصوت عبر الشات.' : mode === 'pending' ? 'مستني الطرف التاني يقبل…' : 'دوس شغّل الصوت. لازم كل واحد يشغّله على جهازه.');
  }
  function pttInvite() {
    if (!S.wsOpen) return toast('الشات مش متصل. اتأكد من النت وجرب تاني.');
    if (!recorderSupported()) return toast('المتصفح ده مش بيدعم التسجيل.');
    pttStop(); ptt.id = crypto.randomUUID();
    pttPaint('pending'); pttTell('invite');
    ptt.expiry = setTimeout(() => { pttStop(); toast('الطرف التاني مردش.'); }, 29000);
  }
  function pttControlIn(msg) {
    if (msg.action === 'invite') {
      if (ptt.id) return;
      $('#ptt-offer')?.remove();
      if (call.state !== 'idle') cleanupCall();
      ptt.id = msg.id; pttPaint('incoming');
      ptt.expiry = setTimeout(() => pttStop(),29000);
      return;
    }
    if (ptt.id !== msg.id) return;
    if (msg.action === 'ready') {
      clearTimeout(ptt.expiry); pttPaint('active');
      ptt.expiry = setTimeout(() => { pttStop(); toast('جلسة الكلام خلصت.'); }, 600000);
    } else if (msg.action === 'slow') {
      pttUseClips(false);
    } else if (msg.action === 'busy' || msg.action === 'end') {
      pttStop(false);
      toast(msg.action === 'busy' ? 'الطرف التاني لازم يفتح الشات ويكون متاح.' : 'جلسة الكلام خلصت.');
    }
  }
  async function pttCapture() {
    if (ptt.mode !== 'active') return;
    const b = $('#ptt-talk');
    if (ptt.recorder?.state === 'recording') { ptt.recorder.stop(); return; }
    if (ptt.recorder || !b || !S.wsOpen || !$('#ptt-play').paused) return;
    const session = ptt.id;
    const mime = pttTypes.find(type => MediaRecorder.isTypeSupported(type));
    if (!mime) return pttText('المتصفح ده مش بيدعم صيغة الصوت المطلوبة.');
    b.disabled = true;
    try {
      const stream = await getMic();
      if (ptt.id !== session || ptt.mode !== 'active') { stream.getTracks().forEach(t => t.stop()); return; }
      ptt.stream = stream;
      const rec = new MediaRecorder(stream,{mimeType:mime,audioBitsPerSecond:24000});
      ptt.recorder = rec;
      const parts = [];
      const began = performance.now();
      rec.ondataavailable = (e) => { if (e.data.size) parts.push(e.data); };
      rec.onerror = () => { pttStop(); toast('التسجيل وقف بسبب مشكلة في المتصفح.'); };
      rec.onstop = async () => {
        clearTimeout(ptt.timer); stream.getTracks().forEach(t => t.stop());
        if (ptt.id !== session) return;
        ptt.stream = null; ptt.recorder = null; b.textContent = 'ابدأ الكلام'; b.disabled = false;
        if (performance.now()-began < 420 || !parts.length) return pttText('المقطع قصير. جرّب تاني.');
        const data = new Blob(parts,{type:mime});
        if (data.size > 96*1024) return pttText('المقطع كبير. جرّب مقطع أقصر.');
        if (!S.wsOpen || S.ws.bufferedAmount > 160*1024) return pttText('النت بطيء، المقطع مبعتش. جرّب تاني.');
        const code = mime.startsWith('audio/mp4') ? 2 : 1;
        try { S.ws.send(new Blob([new Uint8Array([0x50,code]),data])); pttText('المقطع اتبعت. استنى الرد.'); }
        catch { pttText('المقطع مبعتش. جرّب تاني.'); }
      };
      rec.start(); b.disabled = false; b.textContent = 'خلصت، ابعت';
      pttText('اتكلم دلوقتي، لحد 8 ثواني.');
      ptt.timer = setTimeout(() => { if(rec.state === 'recording') rec.stop(); },8000);
    } catch {
      ptt.stream?.getTracks().forEach(t => t.stop()); ptt.stream = null; ptt.recorder = null;
      if (ptt.id === session) { b.disabled = false; pttText('الميكروفون مش متاح. راجع إذن التسجيل.'); }
    }
  }
  function pttPlay(frame) {
    if (ptt.mode !== 'active' || !(frame instanceof ArrayBuffer) || ptt.recorder) return;
    const bytes = new Uint8Array(frame);
    if (bytes.length < 3 || bytes[0] !== 0x50) return;
    if (bytes[1] === 3) { if (ptt.duplexNode) ptt.duplexNode.port.postMessage(bytes.slice(2)); return; }
    if (!ptt.clips) return;
    const player = $('#ptt-play');
    if (!player) return;
    if (ptt.url) URL.revokeObjectURL(ptt.url);
    ptt.url = URL.createObjectURL(new Blob([frame.slice(2)],{ type:bytes[1] === 2 ? 'audio/mp4' : 'audio/webm' }));
    player.src = ptt.url; player.hidden = false;
    pttText('وصلك مقطع صوتي.');
    player.play().catch(() => pttText('وصلك مقطع. دوس تشغيل عشان تسمعه.'));
  }
  function pttOffer() {
    if (!S.wsOpen) return;
    sheet('ptt-offer',(body, box) => {
      body.append(el('h3','sheet-h','الصوت في المكالمة موصلش'));
      body.append(el('p','sheet-note','جرّبوا الصوت عبر الشات. تقدروا تتكلموا في نفس الوقت، بس ممكن الصوت يتأخر لو النت ضعيف. الكلام مش بيتحفظ.'));
      const b = el('button','btn-primary','جرّب الصوت عبر الشات'); b.id = 'ptt-try'; b.type = 'button';
      b.addEventListener('click', () => { box.remove(); pttInvite(); }); body.append(b);
      const close = el('button','btn-soft','اقفل'); close.type = 'button'; close.addEventListener('click',() => box.remove()); body.append(close);
    });
  }

  /* ---------------- websocket ---------------- */
  function wsSend(obj) {
    if (S.ws && S.wsOpen) {
      try { S.ws.send(JSON.stringify(obj)); } catch {}
    }
  }
  function backoff() {
    S.retry = Math.min(S.retry + 1, 6);
    return Math.min(1000 * Math.pow(1.7, S.retry), 15000);
  }
  async function connect() {
    if (!S.token || S.ws) return;
    try {
      const { ticket } = await api('/api/ticket', { method: 'POST' });
      const ws = new WebSocket(API_BASE.replace('https://', 'wss://') + '/api/ws?t=' + encodeURIComponent(ticket));
      S.ws = ws;
      ws.binaryType = 'arraybuffer';
      ws.onopen = () => {
        S.wsOpen = true;
        S.retry = 0;
        clearInterval(S.hb);
        S.hb = setInterval(() => wsSend({ type: 'ping' }), 25000);
        catchUp();
      };
      ws.onmessage = (ev) => {
        if (ev.data instanceof ArrayBuffer) return pttPlay(ev.data);
        let msg;
        try { msg = JSON.parse(ev.data); } catch { return; }
        onWS(msg);
      };
      ws.onclose = () => {
        if (ptt.id) { pttStop(false); toast('جلسة الكلام وقفت عشان الاتصال قطع.'); }
        S.wsOpen = false;
        S.ws = null;
        clearInterval(S.hb);
        setPresence();
        if (S.token) setTimeout(connect, backoff());
      };
      ws.onerror = () => {};
    } catch (e) {
      if (S.token) setTimeout(connect, backoff());
    }
  }

  async function catchUp() {
    const last = S.msgs.length ? S.msgs[S.msgs.length - 1].id : 0;
    if (!last || typeof last !== 'number') return;
    try {
      const { messages } = await api('/api/messages?after=' + last + '&limit=100');
      for (const m of messages) {
        if (!S.byId.has(m.id)) {
          addMessage(m);
          if (m.slot !== S.me.slot) markRead();
        }
      }
      ackIncoming(messages);
    } catch {}
  }

  function onWS(msg) {
    switch (msg.type) {
      case 'ptt': return pttControlIn(msg);
      case 'ready':
        S.online = msg.online || [];
        setPresence();
        break;
      case 'presence':
        S.online = msg.online || [];
        setPresence();
        break;
      case 'message': {
        const m = msg.message;
        if (S.byId.has(m.id)) return;
        addMessage(m);
        if (m.slot !== S.me.slot) {
          wsSend({ type: 'delivered', ids: [m.id] });
          if (document.visibilityState === 'visible') markRead();
          else { S.unread++; document.title = '(' + S.unread + ') Chat Love'; }
        }
        break;
      }
      case 'delivered': {
        for (const id of msg.ids || []) {
          const m = S.byId.get(id);
          if (m) {
            m.delivered_at = msg.at || Date.now();
            if (m._node) refreshMeta(m);
          }
        }
        break;
      }
      case 'read':
        S.otherReadId = Math.max(S.otherReadId, msg.id || 0);
        S.msgs.forEach((m) => { if (m.slot === S.me.slot && m._node) refreshMeta(m); });
        break;
      case 'typing':
        if (msg.slot !== S.me.slot) showTyping(!!msg.on);
        break;
      case 'accounts':
        refreshState();
        break;
      case 'update':
        if (msg.message) applyUpdate(msg.message);
        break;
      case 'call':
        onCallMessage(msg);
        break;
    }
  }

  function refreshMeta(m) {
    const meta = m._node && m._node.querySelector('.meta');
    if (!meta) return;
    const old = meta.querySelector('.ticks');
    const t = ticksNode(m);
    if (old && t) meta.replaceChild(t, old);
    else if (!old && t) meta.append(t);
  }

  async function refreshState() {
    try {
      const st = await api('/api/state');
      S.me = st.me;
      S.other = st.other;
      S.online = st.online || [];
      paintPeer();
      paintMe();
      setPresence();
    } catch {}
  }

  function showTyping(on) {
    const box = $('#typing');
    if (on) {
      box.hidden = false;
      $('#typing-text').textContent = (S.other ? S.other.display : '') + ' بيكتب…';
      clearTimeout(S.peerTypingTimer);
      S.peerTypingTimer = setTimeout(() => (box.hidden = true), 3500);
    } else {
      box.hidden = true;
    }
  }

  let readTimer = null;
  function markRead() {
    const last = S.msgs.length ? S.msgs[S.msgs.length - 1].id : 0;
    if (!last || typeof last !== 'number' || last <= S.lastReadId) return;
    S.lastReadId = last;
    S.unread = 0;
    document.title = 'Chat Love';
    clearTimeout(readTimer);
    readTimer = setTimeout(() => {
      api('/api/read', { method: 'POST', body: { id: last } }).catch(() => {});
    }, 350);
  }

  /* ---------------- composer ---------------- */
  function autosize() {
    const t = $('#input');
    t.style.height = 'auto';
    t.style.height = Math.min(t.scrollHeight, 118) + 'px';
  }
  function refreshComposer() {
    const has = $('#input').value.trim().length > 0;
    $('#btn-send').hidden = !has;
    $('#btn-mic').hidden = has;
  }

  function sendTyping() {
    const now = Date.now();
    if (now - S.typingSentAt > 1800) {
      S.typingSentAt = now;
      wsSend({ type: 'typing', on: true });
    }
    clearTimeout(S.typingStop);
    S.typingStop = setTimeout(() => wsSend({ type: 'typing', on: false }), 2200);
  }

  async function sendText() {
    const input = $('#input');
    const text = input.value.trim();
    if (!text) return;
    input.value = '';
    autosize();
    refreshComposer();
    wsSend({ type: 'typing', on: false });

    const tmp = { id: 'tmp' + ++S.tmp, slot: S.me.slot, kind: 'text', body: text, created_at: Date.now(), pending: true };
    const node = messageNode(tmp);
    tmp._node = node;
    $('#messages-inner').append(node);
    scrollToBottom();

    try {
      const reply = S.replyTo ? S.replyTo.id : null;
      clearReply();
      const { message } = await api('/api/messages', { method: 'POST', body: { kind: 'text', body: text, reply_to: reply } });
      node.remove();
      if (!S.byId.has(message.id)) addMessage(message);
    } catch (e) {
      node.querySelector('.meta span').textContent = 'مبعتتش';
      node.style.opacity = '.6';
      toast('الرسالة مبعتتش، جرّب تاني');
    }
  }

  function uploadWithProgress(blob, onProgress) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', API_BASE + '/api/upload');
      xhr.setRequestHeader('Authorization', 'Bearer ' + S.token);
      xhr.setRequestHeader('Content-Type', blob.type || 'application/octet-stream');
      if (xhr.upload && onProgress) xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded / e.total); };
      xhr.onload = () => {
        let data = {};
        try { data = JSON.parse(xhr.responseText); } catch {}
        if (xhr.status >= 200 && xhr.status < 300) resolve(data);
        else reject(Object.assign(new Error(data.error || 'upload'), { code: data.error, status: xhr.status }));
      };
      xhr.onerror = () => reject(new Error('net'));
      xhr.ontimeout = () => reject(new Error('timeout'));
      xhr.send(blob);
    });
  }

  async function sendBlob(kind, blob, extra) {
    const big = blob.size > 1024 * 1024;
    let lastShown = 0;
    const up = await uploadWithProgress(blob, (ratio) => {
      if (!big) return;
      const pct = Math.round(ratio * 100);
      if (pct - lastShown < 10 && pct < 100) return;
      lastShown = pct;
      toast(pct >= 100 ? 'بيبعت… ثانية واحدة' : 'بيبعت… ' + pct + '%', 4000);
    });
    const reply = S.replyTo ? S.replyTo.id : null;
    clearReply();
    const { message } = await api('/api/messages', {
      method: 'POST',
      body: { kind, media_id: up.id, duration: extra && extra.duration, name: extra && extra.name, reply_to: reply }
    });
    if (!S.byId.has(message.id)) addMessage(message);
  }

  function mbText(bytes) {
    return (bytes / (1024 * 1024)).toFixed(1) + ' ميجا';
  }

  function bigFileDialog(label, size, onShrink) {
    sheet('sheet-big', (body, node) => {
      body.append(el('h3', 'sheet-h', label + ' كبيرة شوية'));
      body.append(el('div', 'sheet-note', 'حجمها ' + mbText(size) + ' والحد الأقصى 8 ميجا. مش هصغّرها من غير ما تسألني.'));
      const list = el('div', 'act-list');
      if (onShrink) {
        const b1 = el('button', 'act-item', 'ابعت نسخة أصغر');
        b1.type = 'button';
        b1.addEventListener('click', async () => {
          node.remove();
          try { await onShrink(); } catch { toast('مبعتتش، جرّب تاني'); }
        });
        list.append(b1);
      } else {
        const b1 = el('button', 'act-item', 'سجّلها من الكاميرا (لحد 30 ثانية)');
        b1.type = 'button';
        b1.addEventListener('click', () => { node.remove(); openCamera(); });
        list.append(b1);
      }
      const b2 = el('button', 'act-item', 'إلغاء');
      b2.type = 'button';
      b2.addEventListener('click', () => node.remove());
      list.append(b2);
      body.append(list);
    });
  }

  async function handleFile(file, forceDoc) {
    if (!file) return;
    const type = file.type || '';
    try {
      if (!forceDoc && type.startsWith('image/')) {
        const heic = /heic|heif/i.test(type) || /\.(heic|heif)$/i.test(file.name || '');
        if (heic) {
          toast('بنحوّل الصورة لصيغة تتعرض على كل الأجهزة…', 2200);
          await sendBlob('image', await compressImage(file, 6000, 0.95));
          return;
        }
        if (file.size > MAX_UPLOAD) {
          return bigFileDialog('الصورة', file.size, async () => {
            toast('بصغّرها وببعتها…', 1800);
            const blob = await compressImage(file, 1600, 0.85);
            await sendBlob('image', blob);
          });
        }
        toast('بيبعت الصورة بالجودة الأصلية…', 1500);
        await sendBlob('image', file);
        return;
      }
      if (!forceDoc && type.startsWith('video/')) {
        if (file.size > MAX_UPLOAD) return bigFileDialog('الفيديو', file.size, null);
        toast('بيبعت الفيديو…', 1600);
        await sendBlob('video', file, { name: file.name });
        return;
      }
      if (file.size > MAX_UPLOAD) return bigFileDialog('الملف', file.size, null);
      toast('بيبعت الملف…', 1600);
      await sendBlob('doc', file, { name: file.name || 'ملف' });
    } catch (e) {
      if (e && e.code === 'too_large') {
        return bigFileDialog(type.startsWith('image/') ? 'الصورة' : 'الملف', file.size, type.startsWith('image/')
          ? async () => { const blob = await compressImage(file, 1600, 0.85); await sendBlob('image', blob); }
          : null);
      }
      toast(e && e.code === 'type' ? 'النوع ده مش مدعوم' : 'مبعتش، جرّب تاني');
    }
  }

  async function imageBitmap(file) {
    if (typeof createImageBitmap === 'function') {
      try { return await createImageBitmap(file); } catch {}
    }
    return new Promise((res, rej) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => { URL.revokeObjectURL(url); res(img); };
      img.onerror = () => { URL.revokeObjectURL(url); rej(new Error('img')); };
      img.src = url;
    });
  }

  async function compressImage(file, maxSide, quality) {
    const bitmap = await imageBitmap(file);
    const max = maxSide || 1500;
    const scale = Math.min(1, max / Math.max(bitmap.width, bitmap.height));
    const w = Math.round(bitmap.width * scale);
    const h = Math.round(bitmap.height * scale);
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(bitmap, 0, 0, w, h);
    const blob = await new Promise((res) => canvas.toBlob(res, 'image/jpeg', quality || 0.82));
    if (!blob) throw new Error('no blob');
    return new File([blob], 'photo.jpg', { type: 'image/jpeg' });
  }

  /* ---------------- voice notes ---------------- */
  const rec = { mr: null, chunks: [], stream: null, startAt: 0, timer: null, stopping: false };

  function recorderSupported() {
    return typeof window.MediaRecorder !== 'undefined' && !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
  }
  function pickAudioMime() {
    const list = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/mpeg', 'audio/ogg;codecs=opus'];
    for (const t of list) {
      try { if (MediaRecorder.isTypeSupported(t)) return t; } catch {}
    }
    return '';
  }

  function showRecordingUI() {
    $('#recording').hidden = false;
    $('#btn-mic').classList.add('rec');
    $('#rec-time').textContent = '0:00';
    $('#rec-wave').innerHTML = '';
    for (let i = 0; i < 22; i++) {
      const b = el('i');
      b.style.animationDelay = (i * 0.06).toFixed(2) + 's';
      b.style.animationDuration = (0.7 + Math.random() * 0.6).toFixed(2) + 's';
      $('#rec-wave').append(b);
    }
    clearInterval(rec.timer);
    rec.timer = setInterval(() => {
      const sec = (Date.now() - rec.startAt) / 1000;
      $('#rec-time').textContent = durText(sec);
      if (sec > 240) stopRecording(true);
    }, 200);
  }

  function finishRecordingUI() {
    clearInterval(rec.timer);
    rec.timer = null;
    $('#recording').hidden = true;
    $('#btn-mic').classList.remove('rec');
    if (rec.stream) {
      try { rec.stream.getTracks().forEach((t) => t.stop()); } catch {}
    }
    rec.stream = null;
    rec.mr = null;
    rec.chunks = [];
    rec.stopping = false;
  }

  async function startRecording() {
    if (rec.mr || rec.stopping) return;
    if (!recorderSupported()) return toast('التسجيل مش مدعوم في المتصفح ده');
    if (!navigator.onLine) return toast('مفيش نت، التسجيل مش هيتبعت');
    try {
      rec.stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 }
      });
    } catch (e) {
      const name = e && e.name;
      return toast(name === 'NotAllowedError' ? 'لازم تسمح للميكروفون من إعدادات المتصفح' : 'مفيش ميكروفون متاح');
    }
    const mime = pickAudioMime();
    try {
      rec.mr = mime ? new MediaRecorder(rec.stream, { mimeType: mime }) : new MediaRecorder(rec.stream);
    } catch (e) {
      finishRecordingUI();
      return toast('التسجيل مش مدعوم في المتصفح ده');
    }
    rec.chunks = [];
    rec.startAt = Date.now();
    rec.mr.ondataavailable = (e) => { if (e.data && e.data.size) rec.chunks.push(e.data); };
    rec.mr.onerror = () => { toast('حصلت مشكلة في التسجيل'); finishRecordingUI(); };
    try {
      rec.mr.start(200);
    } catch (e) {
      finishRecordingUI();
      return toast('التسجيل مش بدأ، جرّب تاني');
    }
    showRecordingUI();
  }

  async function stopRecording(shouldSend) {
    if (!rec.mr || rec.stopping) return;
    rec.stopping = true;
    const mr = rec.mr;
    const duration = (Date.now() - rec.startAt) / 1000;
    const mime = (mr.mimeType || 'audio/webm').split(';')[0];

    if (mr.state !== 'inactive') {
      const stopped = new Promise((res) => { mr.onstop = () => res(true); });
      try { mr.stop(); } catch { mr.onstop = null; }
      await Promise.race([stopped, new Promise((res) => setTimeout(res, 1500))]);
    }

    const chunks = rec.chunks.slice();
    finishRecordingUI();

    if (!shouldSend) return;
    if (!chunks.length) return toast('التسجيل فاضي، جرّب تاني');
    if (duration < 0.7) return toast('التسجيل قصير جداً');

    const blob = new Blob(chunks, { type: mime });
    toast('بيبعت التسجيل…', 1400);
    try {
      await sendBlob('voice', blob, { duration });
    } catch (e) {
      toast(e && e.code === 'type' ? 'نوع التسجيل مش مدعوم' : 'التسجيل مبعتش، جرّب تاني', 3200);
    }
  }

  /* ---------------- calls ---------------- */
  // Relay first: use TURN over TLS even where direct UDP happens to work.
  const ICE_CONFIG = {
    iceTransportPolicy: 'relay',
    iceServers: [{ urls: 'turns:turn.evan-brass.net:443?transport=tcp', username: 'user', credential: 'password' }],
    iceCandidatePoolSize: 0,
    bundlePolicy: 'max-bundle'
  };

  const call = {
    state: 'idle',
    role: null,
    pc: null,
    local: null,
    remote: null,
    pendingIce: [],
    pendingOffer: null,
    waiting: null,
    muted: false,
    held: false,
    peerHeld: false,
    speaker: false,
    startedAt: 0,
    tickId: null,
    statId: null,
    ringId: null,
    restartId: null,
    restarts: 0,
    lastPackets: null,
    silentSince: 0,
    logged: false,
    declined: false
  };

  const CALL_LABELS = {
    outgoing: 'بيرن…',
    incoming: 'مكالمة جاية',
    connecting: 'بيوصل…',
    connected: 'المكالمة شغالة',
    reconnecting: 'الشبكة بتقطع… بيحاول يرجع',
    held: 'المكالمة على الانتظار',
    failed: 'المكالمة مقفلت',
    ended: 'المكالمة قفلت'
  };

  function setCallState(state, text) {
    call.state = state;
    const active = state === 'connected';
    const inCall = active || state === 'reconnecting' || state === 'held' || state === 'connecting';
    $('#call-status').textContent = text || CALL_LABELS[state] || '';
    $('#call-accept').hidden = state !== 'incoming';
    $('#call-mute').hidden = !inCall;
    $('#call-speaker').hidden = !inCall;
    $('#call-hold').hidden = !inCall;
    $('#ctl-accept').hidden = state !== 'incoming';
    $('#ctl-mute').hidden = !inCall;
    $('#ctl-speaker').hidden = !inCall;
    $('#ctl-hold').hidden = !inCall;
    $('#call-timer').hidden = !(active || state === 'reconnecting' || state === 'held');
    $('#call-quality').hidden = !active;
    $('#call-end-label').textContent = state === 'incoming' ? 'رفض' : inCall && state !== 'connecting' ? 'إنهاء' : 'إلغاء';
    if (state === 'held') $('#call-quality').hidden = true;
    clearTimeout(call.setupTimer);
    if (state === 'connecting') call.setupTimer = setTimeout(() => endCall('failed', 'المكالمة موصلتش'), 15000);
  }

  function showCall() {
    $('#call-overlay').hidden = false;
    $('#call-waiting').hidden = true;
    paintPeer();
  }
  function hideCall() {
    $('#call-overlay').hidden = true;
    $('#call-quality').hidden = true;
    $('#call-timer').hidden = true;
    $('#call-waiting').hidden = true;
  }

  async function getMic() {
    return navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
      video: false
    });
  }

  function applyMuteState() {
    if (!call.local) return;
    const on = !call.muted && !call.held;
    call.local.getAudioTracks().forEach((t) => (t.enabled = on));
    $('#call-mute').classList.toggle('off', call.muted);
    $('#call-hold').classList.toggle('on', call.held);
    const audio = $('#remote-audio');
    audio.muted = call.held || call.peerHeld;
  }

  function newPC() {
    const pc = new RTCPeerConnection(ICE_CONFIG);
    pc.onicecandidate = (e) => {
      if (e.candidate) wsSend({ type: 'call', action: 'ice', payload: e.candidate.toJSON() });
    };
    pc.ontrack = (e) => {
      call.remote = e.streams[0];
      const audio = $('#remote-audio');
      audio.srcObject = call.remote;
      audio.play().catch(() => {});
    };
    pc.onconnectionstatechange = () => {
      const st = pc.connectionState;
      if (st === 'connected') {
        call.restarts = 0;
        clearTimeout(call.restartId);
        if (!call.held) setCallState('connected');
        startCallTimer();
        startStats();
      } else if (st === 'disconnected') {
        if (call.state === 'connected' || call.state === 'held') {
          setCallState('reconnecting');
          scheduleRestart();
        }
      } else if (st === 'failed') {
        attemptRestart(true);
      }
    };
    pc.oniceconnectionstatechange = () => {
      if (pc.iceConnectionState === 'failed' && call.role === 'callee' && !call.setupTimer && call.pc === pc) endCall('failed','المكالمة موصلتش');
    };
    call.pc = pc;
    return pc;
  }

  function tuneSdp(sdp) {
    try {
      const ptMatch = /a=rtpmap:(\d+) opus\/48000/i.exec(sdp);
      if (!ptMatch) return sdp;
      const pt = ptMatch[1];
      const re = new RegExp('a=fmtp:' + pt + ' ([^\r\n]*)');
      const m2 = re.exec(sdp);
      if (!m2) return sdp;
      const want = { useinbandfec: '1', usedtx: '1', minptime: '10', stereo: '0', 'sprop-stereo': '0', maxaveragebitrate: '28000' };
      const parts = m2[1].split(';').map((x) => x.trim()).filter(Boolean);
      const have = {};
      for (const p of parts) {
        const [k, v] = p.split('=');
        have[k] = v;
      }
      for (const k of Object.keys(want)) if (have[k] === undefined) parts.push(k + '=' + want[k]);
      return sdp.replace(m2[0], 'a=fmtp:' + pt + ' ' + parts.join(';'));
    } catch {
      return sdp;
    }
  }

  async function setAudioDescription(pc, description) {
    const tuned = tuneSdp(description.sdp);
    try { await pc.setLocalDescription({type:description.type,sdp:tuned}); }
    catch (error) { if (pc.signalingState === 'closed' || tuned === description.sdp) throw error; await pc.setLocalDescription(description); }
  }

  function tuneSender(pc) {
    try {
      const sender = pc.getSenders().find((x) => x.track && x.track.kind === 'audio');
      if (!sender) return;
      if (sender.track && 'contentHint' in sender.track) sender.track.contentHint = 'speech';
      const p = sender.getParameters();
      if (!p.encodings || !p.encodings.length) p.encodings = [{}];
      p.encodings[0].maxBitrate = 32000;
      p.encodings[0].dtx = true;
      p.encodings[0].networkPriority = 'high';
      sender.setParameters(p).catch(() => {});
    } catch {}
  }

  function flushIce() {
    if (!call.pc || !call.pc.remoteDescription) return;
    for (const c of call.pendingIce.splice(0)) {
      call.pc.addIceCandidate(c).catch(() => {});
    }
  }

  async function startCall() {
    if (call.state !== 'idle') return;
    if (!S.other) return toast('لسه مفيش حساب تاني');
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return toast('المتصفح ده مش بيدعم المكالمات');
    if (!S.online.includes(S.other.slot)) toast('مش متصل دلوقتي، هنجرب برضه');
    call.role = 'caller';
    call.restarts = 0;
    call.muted = false;
    call.held = false;
    call.peerHeld = false;
    setCallState('outgoing');
    showCall();
    try {
      call.local = await getMic();
    } catch (e) {
      hideCall();
      setCallState('idle');
      const name = e && e.name;
      return toast(name === 'NotAllowedError' ? 'لازم تسمح للميكروفون من إعدادات المتصفح' : 'مفيش ميكروفون متاح');
    }
    const pc = newPC();
    call.local.getTracks().forEach((t) => pc.addTrack(t, call.local));
    const offer = await pc.createOffer({ offerToReceiveAudio: true });
    await setAudioDescription(pc, offer);
    tuneSender(pc);
    wsSend({ type: 'call', action: 'offer', payload: { sdp: pc.localDescription.sdp, type: 'offer' } });
    clearTimeout(call.ringId);
    call.ringId = setTimeout(() => {
      if (call.state === 'outgoing') endCall('failed', 'محدش رد');
    }, 45000);
  }

  async function acceptCall(offer) {
    const payload = offer && offer.sdp ? offer : call.pendingOffer;
    if (!payload) return;
    clearTimeout(call.ringId);
    call.waiting = null;
    $('#call-waiting').hidden = true;
    setCallState('connecting');
    try {
      call.local = await getMic();
    } catch (e) {
      wsSend({ type: 'call', action: 'decline' });
      cleanupCall();
      return toast('الميكروفون مش مسموح');
    }
    const pc = newPC();
    call.local.getTracks().forEach((t) => pc.addTrack(t, call.local));
    await pc.setRemoteDescription({ type: 'offer', sdp: payload.sdp });
    flushIce();
    const answer = await pc.createAnswer();
    await setAudioDescription(pc, answer);
    tuneSender(pc);
    wsSend({ type: 'call', action: 'answer', payload: { sdp: pc.localDescription.sdp, type: 'answer' } });
    call.pendingOffer = null;
    applyMuteState();
  }

  function declineCall() {
    wsSend({ type: 'call', action: 'decline' });
    cleanupCall();
    toast('رفضت المكالمة');
  }

  function scheduleRestart() {
    clearTimeout(call.restartId);
    call.restartId = setTimeout(() => {
      if (call.state === 'reconnecting') attemptRestart(false);
    }, 3500);
  }

  async function attemptRestart(force) {
    if (call.role !== 'caller' || !call.pc) return;
    if (call.restarts >= 3) {
      endCall('failed', 'المكالمة مش عايزة توصل');
      return;
    }
    call.restarts++;
    if (call.state === 'connected' && !force) return;
    setCallState('reconnecting');
    try {
      const offer = await call.pc.createOffer({ iceRestart: true });
      await setAudioDescription(call.pc, offer);
      tuneSender(call.pc);
      wsSend({ type: 'call', action: 'offer', payload: { sdp: call.pc.localDescription.sdp, type: 'offer', restart: true } });
      scheduleRestart();
    } catch (e) {
      endCall('failed', 'المكالمة قفلت');
    }
  }

  async function onCallMessage(msg) {
    const action = msg.action;
    if (action === 'offer') {
      const payload = msg.payload || {};
      if (payload.restart) {
        if (!call.pc || !call.pc.remoteDescription) return;
        try {
          await call.pc.setRemoteDescription({ type: 'offer', sdp: payload.sdp });
          flushIce();
          const answer = await call.pc.createAnswer();
          await setAudioDescription(call.pc, answer);
          wsSend({ type: 'call', action: 'answer', payload: { sdp: call.pc.localDescription.sdp, type: 'answer' } });
        } catch (e) {}
        return;
      }
      if (call.state !== 'idle') {
        if (call.state === 'incoming') return;
        // a second call while we are already in one: show call waiting
        call.waiting = payload;
        $('#call-waiting').hidden = false;
        if (navigator.vibrate) navigator.vibrate([300, 200, 300]);
        return;
      }
      call.role = 'callee';
      call.pendingOffer = payload;
      call.muted = false;
      call.held = false;
      call.peerHeld = false;
      setCallState('incoming');
      showCall();
      if (navigator.vibrate) navigator.vibrate([400, 250, 400, 250, 400]);
      clearTimeout(call.ringId);
      call.ringId = setTimeout(() => {
        if (call.state === 'incoming') {
          wsSend({ type: 'call', action: 'decline' });
          cleanupCall();
        }
      }, 45000);
      return;
    }
    if (action === 'answer') {
      if (!call.pc) return;
      clearTimeout(call.ringId);
      setCallState('connecting');
      try {
        await call.pc.setRemoteDescription({ type: 'answer', sdp: (msg.payload || {}).sdp });
        flushIce();
      } catch (e) {}
      return;
    }
    if (action === 'ice') {
      if (!msg.payload) return;
      if (call.pc && call.pc.remoteDescription) call.pc.addIceCandidate(msg.payload).catch(() => {});
      else call.pendingIce.push(msg.payload);
      return;
    }
    if (action === 'hold') {
      const held = !!(msg.payload && msg.payload.held);
      call.peerHeld = held;
      applyMuteState();
      if (held) {
        if (call.state === 'connected') $('#call-status').textContent = 'الطرف التاني حط المكالمة على الانتظار';
      } else if (call.state === 'connected') {
        $('#call-status').textContent = CALL_LABELS.connected;
      }
      return;
    }
    if (action === 'decline') {
      if (call.state !== 'idle') {
        call.declined = true;
        cleanupCall();
        toast('مردش على المكالمة');
      }
      return;
    }
    if (action === 'busy') {
      if (call.state === 'outgoing' || call.state === 'connecting') {
        cleanupCall();
        toast('مشغول في مكالمة تانية');
      }
      return;
    }
    if (action === 'end') {
      const offerFallback = call.state === 'connecting' || call.state === 'reconnecting';
      if (call.state !== 'idle') {
        cleanupCall();
        if (offerFallback && S.wsOpen) pttOffer();
        else toast('المكالمة قفلت');
      }
      return;
    }
    if (action === 'unavailable') {
      cleanupCall();
      toast('مش متصل دلوقتي');
    }
  }

  function startCallTimer() {
    if (call.tickId) return;
    call.startedAt = Date.now();
    const box = $('#call-timer');
    box.hidden = false;
    box.textContent = '0:00';
    call.tickId = setInterval(() => {
      box.textContent = durText((Date.now() - call.startedAt) / 1000);
    }, 500);
  }

  function startStats() {
    if (call.statId) return;
    call.lastPackets = null;
    call.statId = setInterval(async () => {
      if (!call.pc || call.pc.connectionState !== 'connected' || call.held) return;
      let report;
      try { report = await call.pc.getStats(); } catch { return; }
      let inbound = null;
      let pair = null;
      report.forEach((r) => {
        if (r.type === 'inbound-rtp' && r.kind === 'audio') inbound = r;
        if (r.type === 'candidate-pair' && r.state === 'succeeded' && r.nominated) pair = r;
      });
      const box = $('#call-quality');
      if (!inbound) { box.hidden = true; return; }
      const now = { lost: inbound.packetsLost || 0, recv: inbound.packetsReceived || 0, at: Date.now() };
      let label = 'الصوت واضح';
      let warn = false;
      if (call.lastPackets) {
        const dl = now.lost - call.lastPackets.lost;
        const dr = now.recv - call.lastPackets.recv;
        const ratio = dr + dl > 0 ? dl / (dr + dl) : 0;
        if (dr === 0 && now.recv === call.lastPackets.recv) {
          if (!call.silentSince) call.silentSince = Date.now();
          if (Date.now() - call.silentSince > 5000) { label = 'مفيش صوت واصل'; warn = true; }
        } else {
          call.silentSince = 0;
        }
        if (ratio > 0.08) { label = 'الشبكة ضعيفة'; warn = true; }
        else if (ratio > 0.02) { label = 'الصوت متوسط'; warn = true; }
      }
      if (pair && pair.currentRoundTripTime > 0.6) { label = 'الشبكة بطيئة'; warn = true; }
      call.lastPackets = now;
      box.hidden = false;
      box.textContent = label;
      box.classList.toggle('warn', warn);
    }, 3000);
  }

  function toggleMute() {
    if (!call.local) return;
    call.muted = !call.muted;
    applyMuteState();
    toast(call.muted ? 'الميكروفون مكتوم' : 'الميكروفون رجع', 1500);
  }

  async function toggleSpeaker() {
    const audio = $('#remote-audio');
    call.speaker = !call.speaker;
    $('#call-speaker').classList.toggle('on', call.speaker);
    if (typeof audio.setSinkId === 'function') {
      try {
        const devices = await navigator.mediaDevices.enumerateDevices();
        const outs = devices.filter((d) => d.kind === 'audiooutput');
        const pick = call.speaker
          ? outs.find((d) => /speaker|external|سماعة خارجية/i.test(d.label)) || outs[outs.length - 1]
          : outs.find((d) => /earpiece|receiver|سماعة أذن/i.test(d.label)) || outs[0];
        if (pick) await audio.setSinkId(pick.deviceId);
        toast(call.speaker ? 'على السماعة الخارجية' : 'على سماعة الأذن', 1600);
        return;
      } catch {}
    }
    toast(call.speaker ? 'الصوت على السماعة: غيّره من زرار الصوت في الموبايل' : 'الصوت على سماعة الأذن: غيّره من زرار الصوت في الموبايل', 2600);
  }

  function toggleHold() {
    if (call.state !== 'connected' && call.state !== 'held') return;
    call.held = !call.held;
    applyMuteState();
    setCallState(call.held ? 'held' : 'connected');
    wsSend({ type: 'call', action: 'hold', payload: { held: call.held } });
    toast(call.held ? 'المكالمة على الانتظار' : 'رجعت للمكالمة', 1600);
  }

  function endCall(stateText, msg) {
    wsSend({ type: 'call', action: 'end' });
    cleanupCall();
    if (stateText === 'failed' && S.wsOpen) pttOffer();
    else if (msg) toast(msg);
  }

  function cleanupCall() {
    if (call.role === 'caller' && call.state !== 'idle' && !call.logged) {
      call.logged = true;
      const outcome = call.state === 'connected' || call.state === 'held' || call.state === 'reconnecting'
        ? 'ended'
        : call.declined ? 'declined' : 'missed';
      const secs = call.startedAt ? Math.round((Date.now() - call.startedAt) / 1000) : 0;
      api('/api/messages', { method: 'POST', body: { kind: 'call', body: JSON.stringify({ s: outcome, d: secs }) } })
        .then(({ message }) => { if (message && !S.byId.has(message.id)) addMessage(message); })
        .catch(() => {});
    }
    clearTimeout(call.ringId);
    clearTimeout(call.setupTimer);
    clearTimeout(call.restartId);
    clearInterval(call.tickId);
    clearInterval(call.statId);
    if (call.local) call.local.getTracks().forEach((t) => t.stop());
    if (call.pc) { try { call.pc.close(); } catch {} }
    const audio = $('#remote-audio');
    audio.srcObject = null;
    audio.muted = false;
    Object.assign(call, {
      state: 'idle',
      role: null,
      pc: null,
      local: null,
      remote: null,
      pendingIce: [],
      pendingOffer: null,
      waiting: null,
      muted: false,
      held: false,
      peerHeld: false,
      restarts: 0,
      lastPackets: null,
      silentSince: 0,
      speaker: false,
      startedAt: 0,
      logged: false,
      declined: false
    });
    ['#call-mute', '#call-hold', '#call-speaker'].forEach((sel) => $(sel).classList.remove('off', 'on'));
    hideCall();
  }

  async function answerWaiting() {
    const offer = call.waiting;
    if (!offer) return;
    wsSend({ type: 'call', action: 'end' });
    cleanupCall();
    call.pendingOffer = offer;
    await acceptCall(offer);
  }

  /* ---------------- emoji, stickers, camera ---------------- */
  const EMOJI = ['❤️','🤍','😍','🥰','😘','😚','🤗','😊','😁','😂','🤣','😅','🙈','😉','😌','😔','😢','😭','🥺','😡','😱','🤔','😴','🤤','😋','😎','🤩','🥳','😇','🙃','😜','🤪','👍','👏','🙏','💪','🤝','👀','💋','💞','💘','💔','🌹','✨','🔥','🎉','🎁','🌙','☀️','⭐','🍫','☕','🧿','🤲','🫶'];

  const STICKER_BASE = 'assets/stickers/';
  let stickersLoaded = false;

  function panelOpen() { return !$('#panel').hidden; }
  function openPanel(tab) {
    $('#panel').hidden = false;
    $('#tab-emoji').classList.toggle('on', tab !== 'stickers');
    $('#tab-stickers').classList.toggle('on', tab === 'stickers');
    $('#panel-emoji').hidden = tab === 'stickers';
    $('#panel-stickers').hidden = tab !== 'stickers';
    if (tab === 'stickers') loadStickers();
  }
  function closePanel() { $('#panel').hidden = true; }

  function buildEmoji() {
    const grid = $('#panel-emoji');
    if (grid.childElementCount) return;
    for (const e of EMOJI) {
      const b = el('button', null, e);
      b.type = 'button';
      b.addEventListener('click', () => insertAtCaret(e));
      grid.append(b);
    }
  }

  function insertAtCaret(text) {
    const input = $('#input');
    const focused = document.activeElement === input;
    const v = input.value;
    let start = focused && input.selectionStart != null ? input.selectionStart : Math.min(S.caret || 0, v.length);
    let end = focused && input.selectionEnd != null ? input.selectionEnd : start;
    input.value = v.slice(0, start) + text + v.slice(end);
    const pos = start + text.length;
    S.caret = pos;
    try { input.setSelectionRange(pos, pos); } catch {}
    autosize();
    refreshComposer();
  }

  async function loadStickers() {
    if (stickersLoaded) return;
    stickersLoaded = true;
    const grid = $('#panel-stickers');
    grid.innerHTML = '';
    try {
      const list = await fetch(STICKER_BASE + 'index.json', { cache: 'no-store' }).then((r) => r.json());
      if (!Array.isArray(list) || !list.length) throw new Error('empty');
      for (const file of list) {
        const b = el('button');
        b.type = 'button';
        const img = el('img');
        img.src = STICKER_BASE + file;
        img.alt = 'ستيكر';
        img.loading = 'lazy';
        b.append(img);
        b.addEventListener('click', () => sendSticker(file));
        grid.append(b);
      }
    } catch (e) {
      stickersLoaded = false;
      grid.append(el('div', 'sheet-note', 'الستيكرات لسه مش متاحة.'));
    }
  }

  async function sendSticker(file) {
    closePanel();
    try {
      const reply = S.replyTo ? S.replyTo.id : null;
      clearReply();
      const { message } = await api('/api/messages', { method: 'POST', body: { kind: 'sticker', body: file, reply_to: reply } });
      if (!S.byId.has(message.id)) addMessage(message);
    } catch (e) {
      toast('الستيكر مبعتش');
    }
  }

  const cam = { stream: null, mr: null, chunks: [], mode: 'photo', startAt: 0, timer: null, recording: false };

  function camSupported() { return !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia); }

  async function openCamera() {
    if (!camSupported()) return toast('الكاميرا مش مدعومة في المتصفح ده');
    const vc = { facingMode: 'user', width: { ideal: 720 }, height: { ideal: 720 }, frameRate: { ideal: 24, max: 30 } };
    try {
      cam.stream = await navigator.mediaDevices.getUserMedia({ video: vc, audio: true });
    } catch (e) {
      try {
        cam.stream = await navigator.mediaDevices.getUserMedia({ video: vc });
      } catch (e2) {
        const name = (e2 && e2.name) || (e && e.name);
        return toast(name === 'NotAllowedError' ? 'لازم تسمح للكاميرا من إعدادات المتصفح' : 'الكاميرا مش متاحة');
      }
    }
    const v = $('#cam-video');
    v.srcObject = cam.stream;
    v.muted = true;
    v.play().catch(() => {});
    $('#camera').hidden = false;
    $('#cam-timer').hidden = true;
    $('#cam-shot').classList.remove('rec');
    $('#cam-mode').textContent = 'صورة';
    cam.mode = 'photo';
  }

  function closeCamera() {
    clearInterval(cam.timer);
    cam.timer = null;
    if (cam.mr && cam.mr.state !== 'inactive') { try { cam.mr.onstop = null; cam.mr.stop(); } catch {} }
    cam.mr = null;
    cam.chunks = [];
    cam.recording = false;
    if (cam.stream) { cam.stream.getTracks().forEach((t) => t.stop()); cam.stream = null; }
    const v = $('#cam-video');
    v.srcObject = null;
    $('#camera').hidden = true;
  }

  function toggleCamMode() {
    if (cam.recording) return;
    cam.mode = cam.mode === 'photo' ? 'video' : 'photo';
    $('#cam-mode').textContent = cam.mode === 'photo' ? 'صورة' : 'فيديو';
  }

  async function camShot() {
    if (!cam.stream) return;
    if (cam.mode === 'photo') {
      const v = $('#cam-video');
      const canvas = document.createElement('canvas');
      const size = Math.min(v.videoWidth || 720, v.videoHeight || 720, 1080);
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext('2d');
      const sx = ((v.videoWidth || size) - size) / 2;
      const sy = ((v.videoHeight || size) - size) / 2;
      ctx.drawImage(v, sx, sy, size, size, 0, 0, size, size);
      const blob = await new Promise((res) => canvas.toBlob(res, 'image/jpeg', 0.85));
      closeCamera();
      if (!blob) return toast('الصورة مطلعتش');
      try {
        await sendBlob('image', new File([blob], 'cam.jpg', { type: 'image/jpeg' }));
      } catch (e) {
        toast('الصورة مبعتشت');
      }
      return;
    }
    if (!cam.recording) {
      const types = ['video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4'];
      const mime = types.find((t) => { try { return MediaRecorder.isTypeSupported(t); } catch { return false; } }) || '';
      try {
        cam.mr = new MediaRecorder(cam.stream, mime ? { mimeType: mime, videoBitsPerSecond: 700000, audioBitsPerSecond: 64000 } : undefined);
      } catch (e) {
        return toast('تسجيل الفيديو مش مدعوم');
      }
      cam.chunks = [];
      cam.mr.ondataavailable = (e) => { if (e.data && e.data.size) cam.chunks.push(e.data); };
      cam.mr.start(250);
      cam.recording = true;
      cam.startAt = Date.now();
      $('#cam-shot').classList.add('rec');
      $('#cam-timer').hidden = false;
      cam.timer = setInterval(() => {
        const sec = (Date.now() - cam.startAt) / 1000;
        $('#cam-timer').textContent = durText(sec);
        if (sec >= 30) camShot();
      }, 200);
      return;
    }
    const duration = (Date.now() - cam.startAt) / 1000;
    const mr = cam.mr;
    cam.recording = false;
    clearInterval(cam.timer);
    cam.timer = null;
    const stopped = new Promise((res) => { mr.onstop = () => res(true); });
    try { mr.stop(); } catch { mr.onstop = null; }
    await Promise.race([stopped, new Promise((res) => setTimeout(res, 1500))]);
    const chunks = cam.chunks.slice();
    const type = (mr.mimeType || 'video/webm').split(';')[0];
    closeCamera();
    if (!chunks.length) return toast('الفيديو مطلعش، جرّب تاني');
    const blob = new Blob(chunks, { type });
    toast('بيبعت الفيديو…', 1600);
    try {
      await sendBlob('video', blob, { duration });
    } catch (e) {
      toast('الفيديو مبعتش');
    }
  }

  /* ---------------- notifications ---------------- */
  function idbSet(key, value) {
    return new Promise((res) => {
      try {
        const r = indexedDB.open('chatlove', 1);
        r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains('kv')) r.result.createObjectStore('kv'); };
        r.onsuccess = () => {
          try {
            const tx = r.result.transaction('kv', 'readwrite');
            tx.objectStore('kv').put(value, key);
            tx.oncomplete = () => res(true);
            tx.onerror = () => res(false);
          } catch { res(false); }
        };
        r.onerror = () => res(false);
      } catch { res(false); }
    });
  }

  function urlB64ToUint8(base64) {
    const pad = '='.repeat((4 - (base64.length % 4)) % 4);
    const raw = atob((base64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
    const out = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
    return out;
  }

  function setNotifyNote(text) {
    const n = $('#notify-note');
    if (n) n.textContent = text;
  }

  function isIOS() {
    return /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  }
  function isStandalone() {
    return window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  }

  async function pushSupported() {
    return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  }

  async function syncSubscription(silent) {
    if (!S.vapid || !(await pushSupported())) return false;
    if (Notification.permission !== 'granted') return false;
    try {
      const reg = await navigator.serviceWorker.ready;
      let sub = await reg.pushManager.getSubscription();
      if (!sub) {
        sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlB64ToUint8(S.vapid) });
      }
      await api('/api/push/subscribe', { method: 'POST', body: { endpoint: sub.endpoint } });
      if (!silent) setNotifyNote('الإشعارات شغالة على الجهاز ده.');
      return true;
    } catch (e) {
      if (!silent) setNotifyNote('المتصفح رفض تسجيل الإشعارات على الجهاز ده.');
      return false;
    }
  }

  async function enableNotifications() {
    if (!(await pushSupported())) return setNotifyNote('الإشعارات مش مدعومة في المتصفح ده.');
    if (isIOS() && !isStandalone()) {
      return setNotifyNote('على الآيفون: ضيف الموقع للشاشة الرئيسية الأول (زرار المشاركة ← إضافة إلى الشاشة الرئيسية)، وبعدين افتحه من الأيقونة وشغّل الإشعارات.');
    }
    if (Notification.permission === 'denied') {
      return setNotifyNote('الإشعارات مقفولة من إعدادات المتصفح. افتحها من هناك وجرّب تاني.');
    }
    const perm = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
    if (perm !== 'granted') return setNotifyNote('من غير إذن الإشعارات مش هينفع نبلّغك.');
    const ok = await syncSubscription(false);
    if (ok) $('#btn-notify').textContent = 'الإشعارات متشغلة';
  }

  /* ---------------- settings ---------------- */
  function openSettings() {
    settingsExtra();
    $('#settings').hidden = false;
    $('#set-name').value = S.me ? S.me.display : '';
    paintMe();
  }
  function closeSettings() { $('#settings').hidden = true; }

  async function saveName() {
    const name = $('#set-name').value.trim();
    if (!name) return;
    try {
      await api('/api/profile', { method: 'POST', body: { display: name } });
      S.me.display = name;
      paintMe();
      toast('الاسم اتغير');
    } catch {
      toast('مش قادر يغير الاسم');
    }
  }

  async function savePassword() {
    const cur = $('#set-cur').value;
    const next = $('#set-new').value;
    if (!cur || next.length < 6) return toast('الباسورد الجديد 6 حروف على الأقل');
    try {
      const { token } = await api('/api/password', { method: 'POST', body: { current: cur, next } });
      S.token = token;
      localStorage.setItem(LS_TOKEN, token);
      $('#set-cur').value = '';
      $('#set-new').value = '';
      toast('الباسورد اتغير');
    } catch {
      toast('الباسورد الحالي غلط');
    }
  }

  async function uploadAvatar(file) {
    try {
      const bitmap = await imageBitmap(file);
      const size = 512;
      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext('2d');
      const s = Math.min(bitmap.width, bitmap.height);
      ctx.drawImage(bitmap, (bitmap.width - s) / 2, (bitmap.height - s) / 2, s, s, 0, 0, size, size);
      const blob = await new Promise((res) => canvas.toBlob(res, 'image/jpeg', 0.86));
      await api('/api/avatar', { method: 'POST', raw: blob, contentType: 'image/jpeg' });
      const st = await api('/api/state');
      S.me = st.me;
      S.other = st.other;
      paintMe();
      toast('الصورة اتغيرت');
    } catch (e) {
      toast('الصورة مرفوعتش');
    }
  }

  /* ================= sheets, reply, actions ================= */
  function findMsg(id) { return S.byId.get(id) || null; }

  function snippet(m) {
    if (!m) return '';
    if (m.deleted) return 'رسالة اتمسحت';
    switch (m.kind) {
      case 'text': return m.body || '';
      case 'image': return '📷 صورة';
      case 'video': return '🎥 فيديو';
      case 'voice': return '🎤 رسالة صوتية';
      case 'sticker': return 'ستيكر';
      case 'doc': return '📄 ' + (m.body || 'ملف');
      case 'location': return '📍 الموقع';
      case 'call': return '📞 مكالمة';
      default: return '';
    }
  }

  function sheet(id, build) {
    const old = document.getElementById(id);
    if (old) old.remove();
    const node = el('div', 'sheet-wrap');
    node.id = id;
    node.innerHTML = '<div class="sheet-backdrop"></div><div class="sheet"><div class="sheet-handle"></div><div class="sheet-body"></div></div>';
    document.body.append(node);
    build(node.querySelector('.sheet-body'), node);
    node.querySelector('.sheet-backdrop').addEventListener('click', () => node.remove());
    return node;
  }

  function replyBar() {
    let bar = $('#reply-bar');
    if (bar) return bar;
    bar = el('div', 'reply-bar');
    bar.id = 'reply-bar';
    bar.hidden = true;
    bar.innerHTML = '<div class="rq"><span class="rq-name"></span><span class="rq-text"></span></div><button class="rq-x" type="button" aria-label="إلغاء">✕</button>';
    const composer = $('.composer');
    composer.parentNode.insertBefore(bar, composer);
    bar.querySelector('.rq-x').addEventListener('click', clearReply);
    return bar;
  }

  function setReply(m) {
    if (!m || m.deleted) return;
    S.replyTo = m;
    const bar = replyBar();
    bar.hidden = false;
    bar.querySelector('.rq-name').textContent = m.slot === S.me.slot ? 'إنت' : (S.other ? S.other.display : '');
    bar.querySelector('.rq-text').textContent = snippet(m);
    try { navigator.vibrate && navigator.vibrate(8); } catch {}
  }
  function clearReply() {
    S.replyTo = null;
    const b = $('#reply-bar');
    if (b) b.hidden = true;
  }

  async function jumpTo(id) {
    let m = findMsg(id);
    if (!m) {
      try {
        const { messages } = await api('/api/messages?before=' + (id + 1) + '&limit=60');
        if (messages && messages.length) {
          S.msgs = [];
          S.byId.clear();
          $('#messages-inner').innerHTML = '';
          for (const x of messages) addMessage(x, false, true);
          m = findMsg(id);
        }
      } catch {}
    }
    if (!m || !m._node) return toast('الرسالة دي مش في الشات دلوقتي');
    m._node.scrollIntoView({ block: 'center', behavior: 'smooth' });
    m._node.classList.add('flash');
    setTimeout(() => { if (m._node) m._node.classList.remove('flash'); }, 1400);
  }

  function applyUpdate(m) {
    const cur = S.byId.get(m.id);
    if (!cur) return;
    const visible = !(m.hidden_for || []).includes(S.me.slot);
    Object.assign(cur, m);
    if (!visible) {
      if (cur._node) cur._node.remove();
      S.byId.delete(m.id);
      S.msgs = S.msgs.filter((x) => x.id !== m.id);
      return;
    }
    if (cur._node) {
      const fresh = messageNode(cur);
      cur._node.replaceWith(fresh);
      cur._node = fresh;
    }
  }

  async function copyText(t) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) await navigator.clipboard.writeText(t);
      else {
        const ta = el('textarea');
        ta.value = t;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.append(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
      }
      toast('اتنسخت');
    } catch { toast('مش قادر ينسخ'); }
  }

  async function openMediaFile(m) {
    if (!m.media_id) return toast('الملف مش موجود');
    const u = await mediaURL(m.media_id);
    if (!u) return toast('الملف مش موجود');
    window.open(u, '_blank');
  }

  async function reactTo(m, emoji) {
    try {
      const { message } = await api('/api/messages/' + m.id + '/react', { method: 'POST', body: { emoji } });
      applyUpdate(message);
    } catch { toast('التفاعل مبعتش'); }
  }

  async function toggleStar(m, on) {
    try {
      const { message } = await api('/api/messages/' + m.id + '/star', { method: 'POST', body: { on } });
      applyUpdate(message);
      toast(on ? 'اتحفظت في المنجمة' : 'اتشالت من المنجمة', 1600);
    } catch { toast('مش قادر'); }
  }

  function editSheet(m) {
    sheet('sheet-edit', (body, node) => {
      body.append(el('h3', 'sheet-h', 'عدّل الرسالة'));
      const ta = el('textarea', 'edit-area');
      ta.value = m.body || '';
      ta.rows = 3;
      body.append(ta);
      const save = el('button', 'btn-primary', 'حفظ');
      save.type = 'button';
      save.addEventListener('click', async () => {
        const text = ta.value.trim();
        if (!text) return toast('الرسالة فاضية');
        save.disabled = true;
        try {
          const { message } = await api('/api/messages/' + m.id + '/edit', { method: 'POST', body: { body: text } });
          applyUpdate(message);
          node.remove();
        } catch {
          save.disabled = false;
          toast('التعديل مبعتش');
        }
      });
      body.append(save);
      setTimeout(() => ta.focus(), 150);
    });
  }

  function deleteSheet(m) {
    const own = m.slot === S.me.slot;
    sheet('sheet-del', (body, node) => {
      body.append(el('h3', 'sheet-h', 'تمسح الرسالة؟'));
      const list = el('div', 'act-list');
      const mk = (label, fn, cls) => {
        const b = el('button', 'act-item' + (cls ? ' ' + cls : ''), label);
        b.type = 'button';
        b.addEventListener('click', () => { node.remove(); fn(); });
        list.append(b);
      };
      mk('حذف عندي بس', async () => {
        try {
          const { message } = await api('/api/messages/' + m.id + '/delete', { method: 'POST', body: { scope: 'me' } });
          applyUpdate(message);
          toast('اتمسحت عندك');
        } catch { toast('مش قادر'); }
      });
      if (own) mk('حذف عند الكل', async () => {
        try {
          const { message } = await api('/api/messages/' + m.id + '/delete', { method: 'POST', body: { scope: 'all' } });
          applyUpdate(message);
          toast('اتمسحت للطرفين');
        } catch { toast('مش قادر'); }
      }, 'danger');
      body.append(list);
    });
  }

  function openActions(m) {
    const own = m.slot === S.me.slot;
    const starred = (m.starred || []).includes(S.me.slot);
    sheet('sheet-msg', (body, node) => {
      const head = el('div', 'act-head');
      head.append(el('span', 'act-from', own ? 'إنت' : (S.other ? S.other.display : '')));
      head.append(el('span', 'act-text', snippet(m)));
      body.append(head);

      const reacts = el('div', 'act-reacts');
      for (const e of QUICK_REACTIONS) {
        const b = el('button', 'act-emoji', e);
        b.type = 'button';
        b.addEventListener('click', () => { node.remove(); reactTo(m, e); });
        reacts.append(b);
      }
      body.append(reacts);

      const list = el('div', 'act-list');
      const item = (label, fn, cls) => {
        const b = el('button', 'act-item' + (cls ? ' ' + cls : ''), label);
        b.type = 'button';
        b.addEventListener('click', () => { node.remove(); fn(); });
        list.append(b);
      };
      item('رد', () => setReply(m));
      if (m.kind === 'text' && !m.deleted) item('نسخ', () => copyText(m.body || ''));
      if (m.kind === 'image' || m.kind === 'video' || m.kind === 'doc' || m.kind === 'voice') item('حفظ الملف على الجهاز', () => saveMedia(m));
      if (m.kind === 'doc' || m.kind === 'video') item('فتح', () => openMediaFile(m));
      if (m.kind === 'image' || m.kind === 'video') item('عرض بالحجم الكامل', () => openLightbox(m));
      item(starred ? 'شيل النجمة' : 'نجمة', () => toggleStar(m, !starred));
      if (own && m.kind === 'text' && !m.deleted) item('تعديل', () => editSheet(m));
      item('حذف', () => deleteSheet(m), 'danger');
      body.append(list);
    });
  }

  const QUICK_REACTIONS = ['❤️', '😂', '😮', '😢', '👍', '🙏'];

  /* ================= search / starred / gallery / info ================= */
  function openSearch() {
    sheet('sheet-search', (body, node) => {
      body.append(el('h3', 'sheet-h', 'دوّر في الشات'));
      const input = el('input', 'search-input');
      input.type = 'search';
      input.placeholder = 'كلمة أو جزء منها…';
      body.append(input);
      const out = el('div', 'search-out');
      body.append(out);
      let t = null;
      const run = async () => {
        const q = input.value.trim();
        out.innerHTML = '';
        if (q.length < 2) return;
        try {
          const { messages } = await api('/api/search?q=' + encodeURIComponent(q));
          if (!messages.length) { out.append(el('div', 'sheet-note', 'مفيش نتايج')); return; }
          for (const m of messages.slice().reverse()) {
            const r = el('button', 'res');
            r.type = 'button';
            const d = el('span', 'res-day', dayText(m.created_at));
            const x = el('span', 'res-text', snippet(m));
            r.append(d, x);
            r.addEventListener('click', () => { node.remove(); jumpTo(m.id); });
            out.append(r);
          }
        } catch { out.append(el('div', 'sheet-note', 'البحث مش شغال دلوقتي')); }
      };
      input.addEventListener('input', () => { clearTimeout(t); t = setTimeout(run, 300); });
      setTimeout(() => input.focus(), 160);
    });
  }

  function messageRowButton(m, onPick) {
    const r = el('button', 'res');
    r.type = 'button';
    r.append(el('span', 'res-day', dayText(m.created_at)));
    r.append(el('span', 'res-text', snippet(m)));
    r.addEventListener('click', () => onPick(m));
    return r;
  }

  async function openStarred() {
    const node = sheet('sheet-star', (body) => {
      body.append(el('h3', 'sheet-h', 'الرسايل المنجمة'));
      body.append(el('div', 'sheet-note', 'بيبعت…'));
    });
    try {
      const { messages } = await api('/api/starred');
      const body = node.querySelector('.sheet-body');
      body.innerHTML = '';
      body.append(el('h3', 'sheet-h', 'الرسايل المنجمة'));
      if (!messages.length) return body.append(el('div', 'sheet-note', 'مفيش رسايل منجمة لسه'));
      const out = el('div', 'search-out');
      for (const m of messages.slice().reverse()) out.append(messageRowButton(m, (x) => { node.remove(); jumpTo(x.id); }));
      body.append(out);
    } catch {
      node.remove();
      toast('مش قادر يجيب المنجمة');
    }
  }

  async function openGallery() {
    const node = sheet('sheet-gal', (body) => {
      body.append(el('h3', 'sheet-h', 'الوسائط والملفات'));
      body.append(el('div', 'sheet-note', 'بيبعت…'));
    });
    let messages;
    try {
      const r = await api('/api/gallery');
      messages = r.messages || [];
    } catch {
      node.remove();
      return toast('مش قادر يجيب الوسائط');
    }
    const body = node.querySelector('.sheet-body');
    body.innerHTML = '';
    body.append(el('h3', 'sheet-h', 'الوسائط والملفات'));
    const tabs = el('div', 'gal-tabs');
    const grid = el('div', 'gal-grid');
    const groups = {
      صور: messages.filter((m) => m.kind === 'image' || m.kind === 'sticker'),
      فيديو: messages.filter((m) => m.kind === 'video'),
      صوت: messages.filter((m) => m.kind === 'voice'),
      ملفات: messages.filter((m) => m.kind === 'doc')
    };
    const show = (name) => {
      grid.innerHTML = '';
      const list = groups[name] || [];
      if (!list.length) { grid.append(el('div', 'sheet-note', 'مفيش حاجة هنا')); return; }
      for (const m of list) {
        if (m.kind === 'doc') {
          const row = el('button', 'gal-doc');
          row.type = 'button';
          row.append(el('span', 'doc-icon', '📄'));
          row.append(el('span', 'doc-name', m.body || 'ملف'));
          row.addEventListener('click', () => openMediaFile(m));
          grid.append(row);
        } else if (m.kind === 'voice') {
          grid.append(messageRowButton(m, (x) => { node.remove(); jumpTo(x.id); }));
        } else {
          const cell = el('button', 'gal-cell');
          cell.type = 'button';
          const img = el('img');
          img.loading = 'lazy';
          mediaURL(m.media_id || m.id).then((u) => { if (u) img.src = u; });
          cell.append(img);
          if (m.kind === 'video') cell.append(el('span', 'gal-play', '▶'));
          cell.addEventListener('click', () => {
            if (m.kind === 'sticker') { node.remove(); jumpTo(m.id); }
            else if (m.kind === 'video') openMediaFile(m);
            else openLightbox(m);
          });
          grid.append(cell);
        }
      }
    };
    for (const name of Object.keys(groups)) {
      const b = el('button', 'gal-tab', name);
      b.type = 'button';
      b.addEventListener('click', () => {
        tabs.querySelectorAll('.gal-tab').forEach((x) => x.classList.toggle('on', x === b));
        show(name);
      });
      if (name === 'صور') b.classList.add('on');
      tabs.append(b);
    }
    body.append(tabs, grid);
    show('صور');
  }

  function openInfo() {
    sheet('sheet-info', (body, node) => {
      const head = el('div', 'info-head');
      const av = el('div', 'avatar big');
      av.textContent = initial(S.other ? S.other.display : '');
      head.append(av);
      const who = el('div', 'info-who');
      who.append(el('div', 'info-name', S.other ? S.other.display : 'لسه مسجلش'));
      const on = S.other && S.online.includes(S.other.slot);
      const ls = S.other && S.other.last_seen ? lastSeenText(S.other.last_seen) : '';
      who.append(el('div', 'info-status', on ? 'متصل دلوقتي' : (ls || 'مش متصل')));
      head.append(who);
      body.append(head);
      if (S.other && S.other.avatar_id) {
        avatarURL(S.other.slot, false).then((u) => {
          if (!u) return;
          av.style.backgroundImage = 'url(' + u + ')';
          av.style.backgroundSize = 'cover';
          av.textContent = '';
        });
      }
      const list = el('div', 'act-list');
      const item = (label, fn) => {
        const b = el('button', 'act-item', label);
        b.type = 'button';
        b.addEventListener('click', () => { node.remove(); fn(); });
        list.append(b);
      };
      item('الوسائط والملفات', openGallery);
      item('الرسايل المنجمة', openStarred);
      item('دوّر في الشات', openSearch);
      item('المظهر والخلفية', openTheme);
      body.append(list);
    });
  }

  function openMore() {
    sheet('sheet-more', (body, node) => {
      const list = el('div', 'act-list');
      const item = (label, fn) => {
        const b = el('button', 'act-item', label);
        b.type = 'button';
        b.addEventListener('click', () => { node.remove(); fn(); });
        list.append(b);
      };
      item('معلومات عن جنجونه', openInfo);
      item('دوّر في الشات', openSearch);
      item('الوسائط والملفات', openGallery);
      item('الرسايل المنجمة', openStarred);
      item('المظهر والخلفية', openTheme);
      item('الإعدادات', openSettings);
      body.append(list);
    });
  }

  /* ================= theme & wallpaper ================= */
  function applyTheme() {
    const t = S.theme === 'dark' ? 'dark' : 'light';
    document.documentElement.dataset.theme = t;
    document.body.dataset.wall = S.wall || '0';
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', t === 'dark' ? '#1A1113' : '#FAF6EF');
  }

  function openTheme() {
    sheet('sheet-theme', (body) => {
      body.append(el('h3', 'sheet-h', 'المظهر'));
      const row = el('div', 'seg');
      [['light', 'فاتح'], ['dark', 'غامق']].forEach(([k, label]) => {
        const b = el('button', 'seg-btn' + (S.theme === k ? ' on' : ''), label);
        b.type = 'button';
        b.addEventListener('click', () => {
          S.theme = k;
          localStorage.setItem('cl.theme', k);
          applyTheme();
          row.querySelectorAll('.seg-btn').forEach((x) => x.classList.toggle('on', x === b));
        });
        row.append(b);
      });
      body.append(row);
      body.append(el('h3', 'sheet-h', 'الخلفية'));
      const walls = el('div', 'walls');
      for (let i = 0; i < 6; i++) {
        const b = el('button', 'wall' + (S.wall === String(i) ? ' on' : ''));
        b.type = 'button';
        b.dataset.w = String(i);
        b.addEventListener('click', () => {
          S.wall = String(i);
          localStorage.setItem('cl.wall', S.wall);
          applyTheme();
          walls.querySelectorAll('.wall').forEach((x) => x.classList.toggle('on', x === b));
        });
        walls.append(b);
      }
      body.append(walls);
    });
  }

  function lastSeenText(ts) {
    const diff = Date.now() - ts;
    if (diff < 60000) return 'آخر ظهور دلوقتي';
    const mins = Math.round(diff / 60000);
    if (mins < 60) return 'آخر ظهور من ' + mins + ' دقيقة';
    const hrs = Math.round(mins / 60);
    if (hrs < 24) return 'آخر ظهور من ' + hrs + ' ساعة';
    return 'آخر ظهور ' + dayText(ts);
  }

  /* ================= attach menu: media, file, location ================= */
  function pickFile(accept, onPick) {
    const inp = el('input');
    inp.type = 'file';
    inp.accept = accept;
    inp.style.position = 'fixed';
    inp.style.left = '-9999px';
    document.body.append(inp);
    inp.addEventListener('change', () => {
      const f = inp.files && inp.files[0];
      setTimeout(() => inp.remove(), 200);
      if (f) onPick(f);
    });
    inp.click();
  }

  function attachMenu() {
    sheet('sheet-attach', (body, node) => {
      const grid = el('div', 'attach-grid');
      const mk = (icon, label, fn) => {
        const b = el('button', 'attach-item');
        b.type = 'button';
        b.append(el('span', 'attach-icon', icon));
        b.append(el('span', 'attach-label', label));
        b.addEventListener('click', () => { node.remove(); fn(); });
        grid.append(b);
      };
      mk('🖼️', 'صورة أو فيديو', () => pickFile('image/*,video/*', handleFile));
      mk('📄', 'ملف', () => pickFile('*/*', (f) => handleFile(f, true)));
      mk('📍', 'الموقع', sendLocation);
      mk('📷', 'الكاميرا', openCamera);
      body.append(grid);
    });
  }

  function sendLocation() {
    if (!navigator.geolocation) return toast('الموقع مش مدعوم في المتصفح ده');
    toast('بنجيب موقعك…', 1600);
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const body = pos.coords.latitude.toFixed(5) + ',' + pos.coords.longitude.toFixed(5);
        try {
          const { message } = await api('/api/messages', { method: 'POST', body: { kind: 'location', body } });
          if (!S.byId.has(message.id)) addMessage(message);
        } catch { toast('الموقع مبعتش'); }
      },
      () => toast('مش قادر يجيب موقعك، اتأكد من إذن الموقع'),
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 60000 }
    );
  }

  /* ================= missed calls, export, install ================= */
  function showMissedBanner(count, id) {
    const old = $('#missed-banner');
    if (old) old.remove();
    const who = S.other ? S.other.display : '';
    const b = el('div', 'missed-banner');
    b.id = 'missed-banner';
    b.append(el('span', 'mb-icon', '📞'));
    b.append(el('span', 'mb-text', count === 1 ? 'فاتتك مكالمة من ' + who : 'فاتك ' + count + ' مكالمات من ' + who));
    const go = el('button', 'mb-go', 'شوف');
    go.type = 'button';
    go.addEventListener('click', () => { b.remove(); jumpTo(id); });
    const x = el('button', 'mb-x', '✕');
    x.type = 'button';
    x.addEventListener('click', () => b.remove());
    b.append(go, x);
    const tb = $('#chat-view').querySelector('.topbar');
    if (tb) tb.insertAdjacentElement('afterend', b);
  }

  function checkMissedCalls() {
    const since = Number(localStorage.getItem('cl.lastOpen') || 0);
    localStorage.setItem('cl.lastOpen', String(Date.now()));
    if (!since || !S.me || !S.msgs.length) return;
    const missed = S.msgs.filter((m) => m.kind === 'call' && m.slot !== S.me.slot && callInfo(m).s === 'missed' && m.created_at > since);
    if (!missed.length) return;
    showMissedBanner(missed.length, missed[missed.length - 1].id);
  }

  async function exportChat() {
    toast('بنجهّز الملف…', 2200);
    try {
      const { messages } = await api('/api/export');
      const lines = [];
      let lastDay = '';
      for (const m of messages) {
        const d = dayText(m.created_at);
        if (d !== lastDay) {
          lines.push('');
          lines.push('— ' + d + ' —');
          lastDay = d;
        }
        const who = m.slot === S.me.slot ? (S.me.display || 'أنا') : (S.other ? S.other.display : 'الطرف التاني');
        let body;
        if (m.deleted) body = '(رسالة اتمسحت)';
        else if (m.kind === 'text') body = m.body || '';
        else body = snippet(m) + (m.duration ? ' (' + durText(m.duration) + ')' : '');
        lines.push('[' + timeText(m.created_at) + '] ' + who + ': ' + body);
      }
      const head = 'Chat Love — نسخة من المحادثة\n' + new Date().toLocaleString('ar-EG-u-nu-latn') + '\n\n';
      const blob = new Blob([head + lines.join('\n')], { type: 'text/plain;charset=utf-8' });
      const a = el('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'chat-love-' + new Date().toISOString().slice(0, 10) + '.txt';
      document.body.append(a);
      a.click();
      setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 5000);
      toast('الملف نزل على جهازك');
    } catch {
      toast('التصدير مش شغال دلوقتي');
    }
  }

  let installPrompt = null;
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    installPrompt = e;
  });

  function installApp() {
    if (window.matchMedia('(display-mode: standalone)').matches) return toast('التطبيق متثبت على الشاشة خلاص');
    if (installPrompt) {
      try {
        installPrompt.prompt();
        installPrompt.userChoice.then(() => { installPrompt = null; }).catch(() => {});
        return;
      } catch {
        installPrompt = null;
      }
    }
    if (isIOS()) return toast('من سفاري: زرار المشاركة ← إضافة إلى الشاشة الرئيسية', 6000);
    toast('من قائمة المتصفح اختار «تثبيت التطبيق» أو «إضافة للشاشة الرئيسية»', 5000);
  }

  function settingsExtra() {
    if ($('#set-extra')) return;
    const logout = $('#btn-logout');
    if (!logout) return;
    const box = el('div', 'set-extra');
    box.id = 'set-extra';
    box.append(el('div', 'sep'));
    box.append(el('h3', null, 'التطبيق'));
    const b1 = el('button', 'btn-soft', 'ثبّت التطبيق على الشاشة');
    b1.addEventListener('click', installApp);
    const b2 = el('button', 'btn-soft', 'صدّر المحادثة كملف');
    b2.addEventListener('click', exportChat);
    box.append(b1, b2);
    logout.parentNode.insertBefore(box, logout);
  }

  /* ---------------- wire up ---------------- */
  function wire() {
    $('#login-form').addEventListener('submit', doLogin);
    $('#register-form').addEventListener('submit', doRegister);
    $('#toggle-mode').addEventListener('click', () => {
      const regShown = !$('#register-form').hidden;
      showAuth(regShown ? 'login' : 'register');
    });

    const input = $('#input');
    input.addEventListener('input', () => {
      S.caret = input.selectionStart == null ? input.value.length : input.selectionStart;
      autosize();
      refreshComposer();
      sendTyping();
    });
    ['click', 'keyup', 'select'].forEach((ev) =>
      input.addEventListener(ev, () => {
        if (input.selectionStart != null) S.caret = input.selectionStart;
      })
    );
    input.addEventListener('focus', () => closePanel());
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendText(); }
    });
    $('#btn-send').addEventListener('click', sendText);

    $('#btn-attach').addEventListener('click', attachMenu);
    $('#file-input').addEventListener('change', (e) => {
      const f = e.target.files && e.target.files[0];
      e.target.value = '';
      if (f) handleFile(f);
    });

    const mic = $('#btn-mic');
    let holdTimer = null;
    let holding = false;
    let started = false;
    let cancelHold = false;
    let holdY = 0;
    mic.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      if (rec.mr) { stopRecording(true); return; }
      holding = true;
      started = false;
      cancelHold = false;
      holdY = e.clientY;
      clearTimeout(holdTimer);
      holdTimer = setTimeout(async () => {
        if (!holding) return;
        started = true;
        await startRecording();
        if (rec.mr) {
          rec.hold = true;
          const hint = $('#rec-hint');
          if (hint) hint.hidden = false;
        }
      }, 170);
    });
    mic.addEventListener('pointermove', (e) => {
      if (!holding || !rec.hold) return;
      const up = holdY - e.clientY;
      if (up > 60 && !cancelHold) {
        cancelHold = true;
        const hint = $('#rec-hint');
        if (hint) hint.textContent = 'سيب عشان تلغي';
      } else if (up <= 60 && cancelHold) {
        cancelHold = false;
        const hint = $('#rec-hint');
        if (hint) hint.textContent = 'سيب عشان تبعت';
      }
    });
    const endPress = (cancelled) => {
      clearTimeout(holdTimer);
      const wasHolding = holding;
      holding = false;
      if (rec.hold) {
        rec.hold = false;
        stopRecording(!cancelHold && !cancelled);
      } else if (!started && wasHolding && !rec.mr) {
        startRecording();
      }
      started = false;
      cancelHold = false;
      const hint = $('#rec-hint');
      if (hint) { hint.hidden = true; hint.textContent = 'سيب عشان تبعت'; }
    };
    mic.addEventListener('pointerup', () => endPress(false));
    mic.addEventListener('pointercancel', () => endPress(true));
    $('#rec-stop').addEventListener('click', () => stopRecording(true));
    $('#rec-cancel').addEventListener('click', () => stopRecording(false));

    $('#btn-emoji').addEventListener('click', () => {
      if (panelOpen()) closePanel();
      else { buildEmoji(); openPanel('emoji'); }
    });
    $('#tab-emoji').addEventListener('click', () => openPanel('emoji'));
    $('#tab-stickers').addEventListener('click', () => openPanel('stickers'));
    $('#btn-camera').addEventListener('click', openCamera);
    $('#cam-close').addEventListener('click', closeCamera);
    $('#cam-shot').addEventListener('click', camShot);
    $('#cam-mode').addEventListener('click', toggleCamMode);
    $('#btn-settings').addEventListener('click', openSettings);
    $('#peer-avatar').addEventListener('click', openSettings);
    $('#settings .sheet-backdrop').addEventListener('click', closeSettings);
    $('#set-name-save').addEventListener('click', saveName);
    $('#set-pass-save').addEventListener('click', savePassword);
    $('#btn-logout').addEventListener('click', () => { closeSettings(); signOut(); });
    const nb = $('#btn-notify');
    if (nb) nb.addEventListener('click', enableNotifications);
    $('#avatar-input').addEventListener('change', (e) => {
      const f = e.target.files && e.target.files[0];
      e.target.value = '';
      if (f) uploadAvatar(f);
    });
    $('#set-avatar').addEventListener('click', () => {
      const f = $('#avatar-input');
      if (f) f.click();
    });

    const bs = $('#btn-search');
    if (bs) bs.addEventListener('click', openSearch);
    const bm = $('#btn-more');
    if (bm) bm.addEventListener('click', openMore);
    $('#btn-call').addEventListener('click', () => startCall().catch(() => { if (call.state !== 'idle') endCall('failed','المكالمة موصلتش'); }));
    $('#call-accept').addEventListener('click', acceptCall);
    $('#call-end').addEventListener('click', () => {
      if (call.state === 'incoming') return declineCall();
      endCall('ended', null);
    });
    $('#call-mute').addEventListener('click', toggleMute);
    $('#call-speaker').addEventListener('click', toggleSpeaker);
    $('#call-hold').addEventListener('click', toggleHold);
    $('#call-waiting-accept').addEventListener('click', answerWaiting);
    $('#call-waiting-decline').addEventListener('click', () => {
      wsSend({ type: 'call', action: 'decline' });
      call.waiting = null;
      $('#call-waiting').hidden = true;
    });

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        markRead();
        if (!S.ws) connect();
      }
    });

    const box = $('#messages');
    box.addEventListener('scroll', async () => {
      S.pinBottom = nearBottom();
      if (box.scrollTop > 60 || !S.msgs.length) return;
      const first = S.msgs[0];
      if (typeof first.id !== 'number') return;
      const prevHeight = box.scrollHeight;
      try {
        const { messages } = await api('/api/messages?before=' + first.id + '&limit=30');
        if (!messages.length) return;
        const inner = $('#messages-inner');
        let lastDay = '';
        const nodes = [];
        for (const m of messages) {
          if (S.byId.has(m.id)) continue;
          const dk = dayKey(m.created_at);
          if (dk !== lastDay) { nodes.push(daySep(m.created_at)); lastDay = dk; }
          S.msgs.unshift(m);
          S.byId.set(m.id, m);
          const n = messageNode(m);
          m._node = n;
          nodes.push(n);
        }
        const anchor = inner.firstChild;
        for (const n of nodes) inner.insertBefore(n, anchor);
        box.scrollTop = box.scrollHeight - prevHeight;
      } catch {}
    });
  }

  if (typeof ResizeObserver === 'function') {
    const ro = new ResizeObserver(() => {
      if (!S.pinBottom) return;
      const box = $('#messages');
      if (!box) return;
      box.scrollTop = box.scrollHeight;
    });
    const inner = $('#messages-inner');
    if (inner) ro.observe(inner);
  }

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
  }

  wire();
  boot();
})();
