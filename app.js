/* Chat Love - private two-person chat */
(() => {
  'use strict';

  const API_BASE = 'https://chat-love.gabaly-platform.workers.dev';
  const LS_TOKEN = 'cl.token';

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
    registrationOpen: false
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
    const res = await fetch(API_BASE + path, { method, headers, body: payload });
    if (res.status === 401 && S.token) {
      signOut(true);
      throw new Error('auth');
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
        if (e.message !== 'auth') { /* network: still show auth */ }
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
    authMsg('');
    try {
      const { token, me } = await api('/api/login', { method: 'POST', body: { handle, password: pass } });
      S.token = token;
      localStorage.setItem(LS_TOKEN, token);
      idbSet('token', token);
      const st = await api('/api/state');
      enterChat(st);
    } catch (err) {
      authMsg(err.status === 429 ? 'محاولات كتير، استنى شوية' : 'الاسم أو الباسورد غلط');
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
    });
  }

  function signOut(silent) {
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
      let lastDay = '';
      let unreadShown = false;
      const inner = $('#messages-inner');
      for (const m of messages) {
        const dk = dayKey(m.created_at);
        if (dk !== lastDay) {
          inner.append(daySep(m.created_at));
          lastDay = dk;
        }
        if (!unreadShown && S.lastReadId && m.id > S.lastReadId && m.slot !== S.me.slot) {
          inner.append(unreadDivider());
          unreadShown = true;
        }
        addMessage(m, false);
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

  function addMessage(m, animate) {
    if (S.byId.has(m.id)) return S.byId.get(m.id);
    S.msgs.push(m);
    S.byId.set(m.id, m);
    const node = messageNode(m);
    m._node = node;
    const inner = $('#messages-inner');
    const emptyNode = inner.querySelector('.empty');
    if (emptyNode) emptyNode.remove();
    const stick = nearBottom();
    inner.append(node);
    if (animate !== false && stick) scrollToBottom();
    return m;
  }

  function nearBottom() {
    const box = $('#messages');
    return box.scrollHeight - box.scrollTop - box.clientHeight < 140;
  }
  function scrollToBottom(instant) {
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

  function messageNode(m) {
    const own = m.slot === S.me.slot;
    const row = el('div', 'row ' + (own ? 'own' : 'other'));
    const bubble = el('div', 'bubble');
    if (m.pending) bubble.classList.add('pending');

    if (m.kind === 'text') {
      bubble.append(el('span', 'txt', m.body || ''));
    } else if (m.kind === 'image') {
      bubble.classList.add('media');
      const img = el('img', 'photo');
      img.alt = 'صورة';
      img.decoding = 'async';
      bubble.append(img);
      mediaURL(m.media_id).then((u) => { if (u) img.src = u; });
      img.addEventListener('click', () => openLightbox(img.src));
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
    }

    const meta = el('div', 'meta');
    meta.append(el('span', null, m.pending ? '…' : timeText(m.created_at)));
    const t = ticksNode(m);
    if (t) meta.append(t);
    bubble.append(meta);
    row.append(bubble);
    return row;
  }

  function voiceNode(m, own) {
    const wrap = el('div', 'voice');
    const btn = el('button');
    btn.type = 'button';
    btn.innerHTML = SVG_PLAY;
    const bar = el('div', 'bar');
    const fill = el('i');
    bar.append(fill);
    const dur = el('span', 'dur', durText(m.duration || 0));
    wrap.append(btn, bar, dur);

    let audio = null;
    let raf = null;
    const reset = () => {
      btn.innerHTML = SVG_PLAY;
      fill.style.width = '0%';
      if (raf) cancelAnimationFrame(raf);
    };
    const tick = () => {
      if (!audio) return;
      const d = audio.duration && isFinite(audio.duration) ? audio.duration : m.duration || 1;
      fill.style.width = Math.min(100, (audio.currentTime / d) * 100) + '%';
      if (!audio.paused) raf = requestAnimationFrame(tick);
    };
    btn.addEventListener('click', async () => {
      if (!audio) {
        const u = await mediaURL(m.media_id);
        if (!u) return toast('الصوت مش متاح');
        audio = new Audio(u);
        audio.preload = 'auto';
        audio.addEventListener('ended', reset);
        audio.addEventListener('pause', () => { btn.innerHTML = SVG_PLAY; });
        audio.addEventListener('play', () => { btn.innerHTML = SVG_PAUSE; tick(); });
      }
      if (audio.paused) {
        document.querySelectorAll('audio').forEach((a) => a !== audio && a.pause());
        audio.play().catch(() => toast('مش قادر يشغل الصوت'));
      } else {
        audio.pause();
      }
    });
    return wrap;
  }

  function openLightbox(src) {
    if (!src) return;
    const box = el('div');
    box.style.cssText = 'position:fixed;inset:0;z-index:90;background:rgba(20,10,14,.94);display:grid;place-items:center;padding:16px;animation:fade .18s both';
    const img = el('img');
    img.src = src;
    img.style.cssText = 'max-width:100%;max-height:100%;border-radius:14px;object-fit:contain';
    box.append(img);
    box.addEventListener('click', () => box.remove());
    document.body.append(box);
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
      ws.onopen = () => {
        S.wsOpen = true;
        S.retry = 0;
        clearInterval(S.hb);
        S.hb = setInterval(() => wsSend({ type: 'ping' }), 25000);
        catchUp();
      };
      ws.onmessage = (ev) => {
        let msg;
        try { msg = JSON.parse(ev.data); } catch { return; }
        onWS(msg);
      };
      ws.onclose = () => {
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
      const { message } = await api('/api/messages', { method: 'POST', body: { kind: 'text', body: text } });
      node.remove();
      if (!S.byId.has(message.id)) addMessage(message);
    } catch (e) {
      node.querySelector('.meta span').textContent = 'مبعتتش';
      node.style.opacity = '.6';
      toast('الرسالة مبعتتش، جرّب تاني');
    }
  }

  async function sendBlob(kind, blob, extra) {
    const up = await api('/api/upload', { method: 'POST', raw: blob, contentType: blob.type || 'application/octet-stream' });
    const { message } = await api('/api/messages', { method: 'POST', body: { kind, media_id: up.id, duration: extra && extra.duration } });
    if (!S.byId.has(message.id)) addMessage(message);
  }

  async function handleFile(file) {
    if (!file) return;
    try {
      const blob = await compressImage(file);
      await sendBlob('image', blob);
    } catch (e) {
      toast('الصورة مبعتتش');
    }
  }

  async function compressImage(file) {
    const bitmap = await createImageBitmap(file);
    const max = 1500;
    const scale = Math.min(1, max / Math.max(bitmap.width, bitmap.height));
    const w = Math.round(bitmap.width * scale);
    const h = Math.round(bitmap.height * scale);
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(bitmap, 0, 0, w, h);
    const blob = await new Promise((res) => canvas.toBlob(res, 'image/jpeg', 0.82));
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
  const ICE_CONFIG = {
    iceServers: [
      { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
      {
        urls: ['turn:openrelay.metered.ca:80', 'turn:openrelay.metered.ca:443', 'turn:openrelay.metered.ca:443?transport=tcp'],
        username: 'openrelayproject',
        credential: 'openrelayproject'
      }
    ],
    iceCandidatePoolSize: 4,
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
    silentSince: 0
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
      if (pc.iceConnectionState === 'failed') attemptRestart(true);
    };
    call.pc = pc;
    return pc;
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
    await pc.setLocalDescription(offer);
    wsSend({ type: 'call', action: 'offer', payload: { sdp: pc.localDescription.sdp, type: 'offer' } });
    clearTimeout(call.ringId);
    call.ringId = setTimeout(() => {
      if (call.state === 'outgoing') endCall('failed', 'محدش رد');
    }, 45000);
  }

  async function acceptCall(offer) {
    const payload = offer || call.pendingOffer;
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
    await pc.setLocalDescription(answer);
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
      await call.pc.setLocalDescription(offer);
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
          await call.pc.setLocalDescription(answer);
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
      if (call.state !== 'idle') {
        cleanupCall();
        toast('المكالمة قفلت');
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
    if (msg) toast(msg);
  }

  function cleanupCall() {
    clearTimeout(call.ringId);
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
      startedAt: 0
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
    const start = input.selectionStart == null ? input.value.length : input.selectionStart;
    const end = input.selectionEnd == null ? input.value.length : input.selectionEnd;
    input.value = input.value.slice(0, start) + text + input.value.slice(end);
    const pos = start + text.length;
    input.focus();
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
      const { message } = await api('/api/messages', { method: 'POST', body: { kind: 'sticker', body: file } });
      if (!S.byId.has(message.id)) addMessage(message);
    } catch (e) {
      toast('الستيكر مبعتش');
    }
  }

  const cam = { stream: null, mr: null, chunks: [], mode: 'photo', startAt: 0, timer: null, recording: false };

  function camSupported() { return !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia); }

  async function openCamera() {
    if (!camSupported()) return toast('الكاميرا مش مدعومة في المتصفح ده');
    try {
      cam.stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: { ideal: 720 }, height: { ideal: 720 }, frameRate: { ideal: 24, max: 30 } },
        audio: true
      });
    } catch (e) {
      const name = e && e.name;
      return toast(name === 'NotAllowedError' ? 'لازم تسمح للكاميرا من إعدادات المتصفح' : 'الكاميرا مش متاحة');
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
        if (sec >= 15) camShot();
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
      const bitmap = await createImageBitmap(file);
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

  /* ---------------- wire up ---------------- */
  function wire() {
    $('#login-form').addEventListener('submit', doLogin);
    $('#register-form').addEventListener('submit', doRegister);
    $('#toggle-mode').addEventListener('click', () => {
      const regShown = !$('#register-form').hidden;
      showAuth(regShown ? 'login' : 'register');
    });

    const input = $('#input');
    input.addEventListener('input', () => { autosize(); refreshComposer(); sendTyping(); });
    input.addEventListener('focus', () => closePanel());
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendText(); }
    });
    $('#btn-send').addEventListener('click', sendText);

    $('#btn-attach').addEventListener('click', () => $('#file-input').click());
    $('#file-input').addEventListener('change', (e) => {
      const f = e.target.files && e.target.files[0];
      e.target.value = '';
      if (f) handleFile(f);
    });

    $('#btn-mic').addEventListener('click', () => {
      if (rec.mr) stopRecording(true);
      else startRecording();
    });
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

    $('#btn-call').addEventListener('click', startCall);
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

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
  }

  wire();
  boot();
})();
