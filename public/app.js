(() => {
  'use strict';

  const $ = (s) => document.querySelector(s);
  const W = 480, H = 600; // 纸条的逻辑尺寸（4:5）

  const state = {
    id: Math.random().toString(36).slice(2, 10) + Date.now().toString(36),
    name: '',
    room: '',
    roster: [],
    target: null, // 同学 id / 'all' / null
    writingIds: new Set(),
    muted: localStorage.getItem('pn-muted') === '1',
    busy: false,
    lan: [],
    port: location.port,
    unread: 0,
  };

  // ============ 小工具 ============
  function el(tag, cls, props) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (props) Object.assign(e, props);
    return e;
  }
  function toast(msg) {
    const t = el('div', 'toast', { textContent: msg });
    $('#toasts').append(t);
    setTimeout(() => t.classList.add('out'), 2600);
    setTimeout(() => t.remove(), 3100);
  }
  const p2 = (n) => String(n).padStart(2, '0');
  function fmtTime(t) {
    const d = new Date(t);
    return `${d.getMonth() + 1}月${d.getDate()}日 ${p2(d.getHours())}:${p2(d.getMinutes())}`;
  }
  function fileTime(t) {
    const d = new Date(t);
    return `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}`;
  }
  function nameOf(id) {
    const c = state.roster.find((r) => r.id === id);
    return c ? c.name : '某位同学';
  }
  function hue(str) {
    let h = 0;
    for (const ch of str) h = (h * 31 + ch.codePointAt(0)) % 360;
    return h;
  }
  // 等动画结束；后台标签页不渲染帧时用定时器兜底，保证流程不卡住
  function done(anim, ms) {
    return Promise.race([anim.finished.catch(() => {}), new Promise((r) => setTimeout(r, ms + 150))]).then(() => {
      try { anim.finish(); } catch {}
    });
  }
  function loadImg(src) {
    return new Promise((res, rej) => {
      const i = new Image();
      i.onload = () => res(i);
      i.onerror = rej;
      i.src = src;
    });
  }
  function download(url, name) {
    const a = el('a', null, { href: url, download: name });
    document.body.append(a);
    a.click();
    a.remove();
  }
  function post(path, data) {
    return fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ room: state.room, from: state.id, ...data }),
    }).then((r) => r.json());
  }
  function updateTitle() {
    document.title = (state.unread ? `(${state.unread}) ` : '') + '传纸条' + (state.room ? ` · 教室${state.room}` : '');
  }

  // ============ 音效（纯合成，无需素材） ============
  let actx;
  function sfx(kind) {
    if (state.muted) return;
    try {
      actx = actx || new (window.AudioContext || window.webkitAudioContext)();
      const cfg = {
        fold: { dur: 0.13, type: 'highpass', f: 2600, g: 0.28 },
        whoosh: { dur: 0.5, type: 'bandpass', f: 500, g: 0.55 },
        land: { dur: 0.18, type: 'lowpass', f: 700, g: 0.7 },
        rip: { dur: 0.35, type: 'highpass', f: 1800, g: 0.3 },
      }[kind];
      const n = Math.floor(actx.sampleRate * cfg.dur);
      const buf = actx.createBuffer(1, n, actx.sampleRate);
      const d = buf.getChannelData(0);
      for (let i = 0; i < n; i++) {
        const t = i / n;
        let env = kind === 'whoosh' ? Math.sin(Math.PI * t) ** 2 : (1 - t) ** 3;
        if (kind === 'rip') env *= 0.6 + 0.4 * Math.sin(t * 90);
        d[i] = (Math.random() * 2 - 1) * env;
      }
      const src = actx.createBufferSource();
      src.buffer = buf;
      const f = actx.createBiquadFilter();
      f.type = cfg.type;
      f.frequency.value = cfg.f;
      if (kind === 'whoosh') {
        f.frequency.setValueAtTime(350, actx.currentTime);
        f.frequency.exponentialRampToValueAtTime(2600, actx.currentTime + cfg.dur);
      }
      const g = actx.createGain();
      g.gain.value = cfg.g;
      src.connect(f).connect(g).connect(actx.destination);
      src.start();
    } catch {}
  }

  // ============ 抽屉（IndexedDB 本地保存） ============
  const DB = {
    db: null,
    open() {
      if (this.db) return Promise.resolve(this.db);
      return new Promise((res, rej) => {
        const r = indexedDB.open('paper-notes', 1);
        r.onupgradeneeded = () => r.result.createObjectStore('notes', { keyPath: 'id' });
        r.onsuccess = () => res((this.db = r.result));
        r.onerror = () => rej(r.error);
      });
    },
    async tx(mode, fn) {
      const db = await this.open();
      return new Promise((res, rej) => {
        const t = db.transaction('notes', mode);
        const req = fn(t.objectStore('notes'));
        t.oncomplete = () => res(req && req.result);
        t.onerror = () => rej(t.error);
      });
    },
    put(n) { return this.tx('readwrite', (s) => s.put(n)); },
    del(id) { return this.tx('readwrite', (s) => s.delete(id)); },
    all() { return this.tx('readonly', (s) => s.getAll()); },
  };
  async function refreshDrawerCount() {
    try {
      const list = await DB.all();
      $('#drawerCount').textContent = list.length;
    } catch {}
  }

  // ============ 画板 ============
  const pad = $('#pad'), live = $('#live'), paper = $('#paper');
  const dpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
  for (const c of [pad, live]) { c.width = W * dpr; c.height = H * dpr; }
  const pctx = pad.getContext('2d', { willReadFrequently: true });
  const lctx = live.getContext('2d');
  pctx.scale(dpr, dpr);
  lctx.scale(dpr, dpr);

  const TOOLS = {
    pencil: { color: '#56575c', alpha: 0.88, w: [1.4, 2.4, 3.8] },
    black: { color: '#1d1f24', alpha: 1, w: [2, 3.6, 6] },
    blue: { color: '#1f4fbf', alpha: 1, w: [2, 3.6, 6] },
    red: { color: '#d22f2f', alpha: 1, w: [2, 3.6, 6] },
    marker: { color: '#ffd92e', alpha: 0.5, w: [12, 18, 28], multiply: true },
    eraser: { erase: true, w: [10, 22, 40] },
  };
  let tool = 'black', sizeIdx = 1;
  let drawing = false, pts = [], undoStack = [];

  const styleNow = () => ({ ...TOOLS[tool], w: TOOLS[tool].w[sizeIdx] });

  function pos(e) {
    const r = live.getBoundingClientRect();
    return { x: ((e.clientX - r.left) * W) / r.width, y: ((e.clientY - r.top) * H) / r.height };
  }
  function strokePath(ctx, p, s) {
    ctx.save();
    ctx.globalAlpha = s.alpha;
    ctx.strokeStyle = ctx.fillStyle = s.color;
    ctx.lineWidth = s.w;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    if (s.multiply) ctx.globalCompositeOperation = 'multiply';
    if (p.length === 1) {
      ctx.beginPath();
      ctx.arc(p[0].x, p[0].y, s.w / 2, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.beginPath();
      ctx.moveTo(p[0].x, p[0].y);
      for (let i = 1; i < p.length - 1; i++) {
        const mx = (p[i].x + p[i + 1].x) / 2, my = (p[i].y + p[i + 1].y) / 2;
        ctx.quadraticCurveTo(p[i].x, p[i].y, mx, my);
      }
      const l = p[p.length - 1];
      ctx.lineTo(l.x, l.y);
      ctx.stroke();
    }
    ctx.restore();
  }
  function eraseSeg(a, b, w) {
    pctx.save();
    pctx.globalCompositeOperation = 'destination-out';
    pctx.lineWidth = w;
    pctx.lineCap = 'round';
    pctx.beginPath();
    pctx.moveTo(a.x, a.y);
    pctx.lineTo(b.x + 0.01, b.y);
    pctx.stroke();
    pctx.restore();
  }
  function renderLive() {
    lctx.clearRect(0, 0, W, H);
    strokePath(lctx, pts, styleNow());
  }
  function pushUndo() {
    undoStack.push(pctx.getImageData(0, 0, pad.width, pad.height));
    if (undoStack.length > 30) undoStack.shift();
  }
  function isBlank() {
    const d = pctx.getImageData(0, 0, pad.width, pad.height).data;
    for (let i = 3; i < d.length; i += 4) if (d[i]) return false;
    return true;
  }
  function updateHint() {
    $('#paperHint').classList.toggle('gone', !isBlank());
  }

  const ring = $('#eraserRing');
  function moveRing(e) {
    if (tool !== 'eraser') return;
    const r = live.getBoundingClientRect();
    const size = (TOOLS.eraser.w[sizeIdx] * r.width) / W;
    ring.style.width = ring.style.height = size + 'px';
    ring.style.left = e.clientX - r.left + 'px';
    ring.style.top = e.clientY - r.top + 'px';
    ring.classList.add('show');
  }
  live.addEventListener('pointerleave', () => ring.classList.remove('show'));

  live.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    live.setPointerCapture(e.pointerId);
    drawing = true;
    pushUndo();
    pts = [pos(e)];
    setWriting();
    $('#paperHint').classList.add('gone');
    if (tool === 'eraser') eraseSeg(pts[0], pts[0], styleNow().w);
    else renderLive();
  });
  live.addEventListener('pointermove', (e) => {
    moveRing(e);
    if (!drawing) return;
    const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
    const s = styleNow();
    for (const ev of evs.length ? evs : [e]) {
      const p = pos(ev);
      const last = pts[pts.length - 1];
      if (Math.hypot(p.x - last.x, p.y - last.y) < 0.7) continue;
      pts.push(p);
      if (s.erase) eraseSeg(last, p, s.w);
    }
    if (!s.erase) renderLive();
    setWriting();
  });
  function endStroke() {
    if (!drawing) return;
    drawing = false;
    const s = styleNow();
    if (!s.erase) {
      lctx.clearRect(0, 0, W, H);
      strokePath(pctx, pts, s);
    }
    pts = [];
    updateHint();
  }
  live.addEventListener('pointerup', endStroke);
  live.addEventListener('pointercancel', endStroke);

  function undo() {
    if (!undoStack.length) return;
    pctx.putImageData(undoStack.pop(), 0, 0);
    updateHint();
  }
  $('#undoBtn').onclick = undo;
  $('#clearBtn').onclick = () => {
    if (isBlank()) return;
    pushUndo();
    sfx('rip');
    paper.animate(
      [{ transform: 'none' }, { transform: 'rotate(-2deg) translateY(-8px)' }, { transform: 'none' }],
      { duration: 280, easing: 'ease-out' }
    );
    pctx.clearRect(0, 0, W, H);
    updateHint();
  };
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.target.matches('input')) {
      e.preventDefault();
      undo();
    }
    if (e.key === 'Escape') {
      closeDrawer();
      if (!$('#viewer').classList.contains('hidden') && !$('#viewerBar').classList.contains('hidden')) closeViewer();
    }
  });

  document.querySelectorAll('.pen').forEach((b) => {
    b.onclick = () => {
      document.querySelectorAll('.pen').forEach((x) => x.classList.toggle('active', x === b));
      tool = b.dataset.tool;
      paper.classList.toggle('erasing', tool === 'eraser');
    };
  });
  document.querySelectorAll('.size').forEach((b) => {
    b.onclick = () => {
      document.querySelectorAll('.size').forEach((x) => x.classList.toggle('active', x === b));
      sizeIdx = +b.dataset.size;
    };
  });

  // “正在写…”状态
  let writingTimer = null, writingOn = false;
  function setWriting() {
    if (!state.room) return;
    if (!writingOn) {
      writingOn = true;
      post('/status', { writing: true }).catch(() => {});
    }
    clearTimeout(writingTimer);
    writingTimer = setTimeout(() => {
      writingOn = false;
      post('/status', { writing: false }).catch(() => {});
    }, 2500);
  }

  // ============ 导出成图片 ============
  async function renderPNG(image, caption) {
    const s = 2;
    const c = el('canvas');
    c.width = W * s;
    c.height = H * s;
    const x = c.getContext('2d');
    x.scale(s, s);
    x.fillStyle = '#fdfbf4';
    x.fillRect(0, 0, W, H);
    x.fillStyle = '#bcd3e8';
    for (let y = 29; y < H; y += 30) x.fillRect(0, y, W, 1);
    x.fillStyle = '#e9a3a3';
    x.fillRect(55, 0, 2, H);
    const img = await loadImg(image);
    x.drawImage(img, 0, 0, W, H);
    if (caption) {
      x.font = '13px KaiTi, STKaiti, serif';
      x.fillStyle = 'rgba(90, 75, 60, .65)';
      x.textAlign = 'right';
      x.fillText(caption, W - 14, H - 12);
    }
    return c.toDataURL('image/png');
  }
  function captionOf(n) {
    if (n.dir === 'in') return `${n.fromName} 传给 ${n.toName || '我'} · ${fmtTime(n.time)}`;
    if (n.dir === 'out') return `${n.fromName} 传给 ${n.toName} · ${fmtTime(n.time)}`;
    return `${n.fromName} 的草稿 · ${fmtTime(n.time)}`;
  }
  async function saveNoteFile(n) {
    const url = await renderPNG(n.image, captionOf(n));
    const who = n.dir === 'in' ? `来自${n.fromName}` : n.dir === 'out' ? `给${n.toName}` : '草稿';
    download(url, `纸条-${who}-${fileTime(n.time)}.png`);
  }

  $('#saveBtn').onclick = async () => {
    if (isBlank()) return toast('纸上还是空的哦');
    const n = {
      id: 'd-' + Date.now(),
      dir: 'draft',
      fromName: state.name || '我',
      image: pad.toDataURL('image/png'),
      time: Date.now(),
      room: state.room,
    };
    await DB.put(n).catch(() => {});
    refreshDrawerCount();
    await saveNoteFile(n);
    toast('已保存到电脑，也放进了抽屉');
  };

  // ============ 折纸动画 ============
  function makeSheet(w, h, image) {
    const s = el('div', 'sheet paper-face');
    s.style.width = w + 'px';
    s.style.height = h + 'px';
    if (image) s.append(el('img', null, { src: image, draggable: false }));
    return s;
  }
  function fill(p, face, full, ox, oy) {
    if (face === 'back') {
      p.classList.add('paper-back');
    } else {
      const s = makeSheet(full.w, full.h, full.image);
      s.style.left = -ox + 'px';
      s.style.top = -oy + 'px';
      p.append(s);
    }
  }
  function place(e, x, y, w, h) {
    Object.assign(e.style, { left: x + 'px', top: y + 'px', width: w + 'px', height: h + 'px' });
  }
  // 一次对折：axis 'x' = 上半往下折；'y' = 左半往右折
  function buildStage(st, full) {
    const box = el('div', 'fstage');
    place(box, st.x, st.y, st.w, st.h);
    let sR, fR, origin;
    if (st.axis === 'x') {
      sR = [0, st.h / 2, st.w, st.h / 2];
      fR = [0, 0, st.w, st.h / 2];
      origin = '50% 100%';
    } else {
      sR = [st.w / 2, 0, st.w / 2, st.h];
      fR = [0, 0, st.w / 2, st.h];
      origin = '100% 50%';
    }
    const stat = el('div', 'fp');
    place(stat, ...sR);
    fill(stat, st.face, full, st.x + sR[0], st.y + sR[1]);
    const shade = el('div', 'shade');
    stat.append(shade);

    const flap = el('div', 'flap');
    place(flap, ...fR);
    flap.style.transformOrigin = origin;
    const front = el('div', 'fp face');
    fill(front, st.face, full, st.x + fR[0], st.y + fR[1]);
    const back = el('div', 'fp face paper-back back-' + st.axis);
    flap.append(front, back);
    box.append(stat, flap);
    return { box, flap, shade };
  }
  function animFlap({ flap, shade }, axis, reverse, dur) {
    const fn = axis === 'x' ? 'rotateX' : 'rotateY';
    const end = axis === 'x' ? -180 : 180;
    const k = [
      { transform: `translateZ(1px) ${fn}(0deg)` },
      { transform: `translateZ(1px) ${fn}(${end / 2}deg)`, offset: 0.5 },
      { transform: `translateZ(1px) ${fn}(${end}deg)` },
    ];
    const sk = [{ opacity: 0 }, { opacity: 0.18, offset: 0.7 }, { opacity: 0 }];
    if (reverse) k.reverse().forEach((f) => f.offset !== undefined && (f.offset = 1 - f.offset));
    const opts = { duration: dur, easing: 'cubic-bezier(.55,.05,.35,1)', fill: 'both' };
    shade.animate(sk, opts);
    return done(flap.animate(k, opts), dur);
  }
  // 折三次：整张 → 1/2 → 1/4 → 1/8
  async function foldSeq(wrap, w, h, image, reverse) {
    const full = { w, h, image };
    let stages = [
      { x: 0, y: 0, w, h, axis: 'x', face: 'sheet' },
      { x: 0, y: h / 2, w, h: h / 2, axis: 'y', face: 'back' },
      { x: w / 2, y: h / 2, w: w / 2, h: h / 2, axis: 'x', face: 'back' },
    ];
    if (reverse) stages = stages.reverse();
    for (const st of stages) {
      const s = buildStage(st, full);
      wrap.replaceChildren(s.box);
      sfx('fold');
      await animFlap(s, st.axis, reverse, reverse ? 380 : 340);
    }
  }
  function makeFolded(rect, label) {
    const f = el('div', 'folded paper-back');
    place(f, rect.x, rect.y, rect.w, rect.h);
    if (label) f.append(el('span', null, { textContent: label }));
    return f;
  }
  // 抛物线飞行
  function flyArc(elm, from, to, { spin = 540, endScale = 0.25, lift = 200, dur = 760, fade = false, startRot = 0 } = {}) {
    const cx = from.x + from.w / 2, cy = from.y + from.h / 2;
    const frames = [];
    const N = 24;
    for (let i = 0; i <= N; i++) {
      const t = i / N;
      const dx = (to.x - cx) * t;
      const dy = (to.y - cy) * t - lift * 4 * t * (1 - t);
      const s = 1 + (endScale - 1) * t;
      const r = startRot + spin * (1 - (1 - t) ** 2);
      const f = { transform: `translate(${dx}px, ${dy}px) rotate(${r}deg) scale(${s})` };
      if (fade) f.opacity = t > 0.8 ? 1 - (t - 0.8) / 0.2 : 1;
      frames.push(f);
    }
    return done(elm.animate(frames, { duration: dur, easing: 'linear', fill: 'forwards' }), dur);
  }
  function centerOf(e) {
    const r = e.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }

  // ============ 丢纸条 ============
  const throwBtn = $('#throwBtn');
  throwBtn.onclick = throwNote;

  async function throwNote() {
    if (state.busy) return;
    if (!state.target) {
      toast('教室里还没有别的同学，先把邀请链接发给TA吧');
      $('#inviteBtn').animate([{ transform: 'scale(1)' }, { transform: 'scale(1.15)' }, { transform: 'scale(1)' }], { duration: 400, iterations: 2 });
      return;
    }
    if (isBlank()) return toast('纸条上还什么都没写呢～');
    state.busy = true;
    throwBtn.disabled = true;

    const image = pad.toDataURL('image/png');
    const targetId = state.target;
    const toName = targetId === 'all' ? '全班' : nameOf(targetId);
    const sending = post('/send', { to: targetId, image }).catch(() => null);

    const r = paper.getBoundingClientRect();
    const w = r.width, h = r.height;
    const layer = $('#foldLayer');
    const wrap = el('div', 'fwrap');
    place(wrap, r.left, r.top, w, h);
    layer.append(wrap);
    paper.classList.add('folding');
    await foldSeq(wrap, w, h, image, false);

    const noteRect = { x: r.left + w / 2, y: r.top + (3 * h) / 4, w: w / 2, h: h / 4 };
    wrap.remove();
    const fly = makeFolded(noteRect, `To: ${toName}`);
    layer.append(fly);
    const seatEl = targetId === 'all' ? $('#seats') : document.querySelector(`.seat[data-id="${targetId}"]`);
    const dest = seatEl ? centerOf(seatEl) : { x: innerWidth - 80, y: 40 };
    await new Promise((res) => setTimeout(res, 120));
    sfx('whoosh');
    await flyArc(fly, noteRect, dest, { spin: 600, endScale: 0.18, lift: 260, dur: 720, fade: true });
    fly.remove();

    // 换一张新纸
    pctx.clearRect(0, 0, W, H);
    undoStack = [];
    paper.classList.remove('folding');
    updateHint();
    paper.animate(
      [{ transform: 'translateY(60px) rotate(3deg)', opacity: 0 }, { transform: 'none', opacity: 1 }],
      { duration: 420, easing: 'cubic-bezier(.2,.9,.3,1.2)' }
    );

    const res = await sending;
    if (res && res.ok && res.delivered) {
      toast(`纸条稳稳落在了 ${toName} 的桌上`);
      DB.put({
        id: 'out-' + (res.id || Date.now()),
        dir: 'out',
        fromName: state.name,
        toName,
        image,
        time: Date.now(),
        room: state.room,
      }).then(refreshDrawerCount).catch(() => {});
    } else {
      toast('糟糕，纸条掉地上了（没送到），已经捡回来');
      const img = await loadImg(image);
      pctx.drawImage(img, 0, 0, W, H);
      updateHint();
    }
    state.busy = false;
    updateThrowBtn();
  }

  // ============ 收纸条 ============
  const pile = $('#inboxPile');
  async function receiveNote(note) {
    const n = { ...note, id: 'in-' + note.id, dir: 'in', toName: note.toAll ? '全班' : state.name, room: state.room };
    DB.put(n).then(refreshDrawerCount).catch(() => {});
    state.unread++;
    updateTitle();
    $('#inboxEmpty').classList.add('hidden');

    const pr = pile.getBoundingClientRect();
    const nw = 120, nh = 75;
    const lx = 6 + Math.random() * Math.max(0, pr.width - nw - 12);
    const ly = 6 + Math.random() * Math.max(0, Math.min(pr.height, 340) - nh - 12);
    const rot = -18 + Math.random() * 36;

    const seatEl = document.querySelector(`.seat[data-id="${note.from}"]`);
    const src = seatEl ? centerOf(seatEl) : { x: innerWidth / 2, y: 40 };
    const startRect = { x: src.x - nw / 2, y: src.y - nh / 2, w: nw, h: nh };
    const fly = makeFolded(startRect, `From ${note.fromName}`);
    $('#foldLayer').append(fly);
    fly.style.transform = 'scale(.3)';
    sfx('whoosh');
    await flyArc(fly, startRect, { x: pr.left + lx + nw / 2, y: pr.top + ly + nh / 2 }, { spin: 720 + rot, endScale: 1, lift: 180, dur: 820, startRot: 0 });
    sfx('land');
    fly.remove();

    const item = el('button', 'inbox-item folded paper-back');
    item.type = 'button';
    item.style.position = 'absolute';
    item.style.left = (lx / Math.max(pr.width, 1)) * 100 + '%';
    item.style.top = ly + 'px';
    item.style.setProperty('--r', rot + 'deg');
    item.append(el('span', null, { textContent: `From ${note.fromName}` }), el('i', 'dot'));
    item.title = '点开看看';
    item.onclick = () => {
      state.unread = Math.max(0, state.unread - 1);
      updateTitle();
      openNote(n, item);
    };
    pile.append(item);
    item.animate([{ transform: `rotate(${rot}deg) scale(1.12)` }, { transform: `rotate(${rot}deg) scale(1)` }], { duration: 220, easing: 'ease-out' });
    toast(`${note.fromName} 丢给你一张纸条！`);
  }

  // ============ 拆开看 ============
  const viewer = $('#viewer'), vStage = $('#viewerStage'), vBar = $('#viewerBar');
  let viewing = null;
  function viewerGeom() {
    const w = Math.min(480, innerWidth * 0.92, (innerHeight - 150) * 0.8);
    const h = w * 1.25;
    return { w, h, left: (innerWidth - w) / 2, top: Math.max(16, (innerHeight - h - 100) / 2) };
  }
  async function openNote(n, fromEl) {
    viewing = n;
    viewer.classList.remove('hidden');
    vBar.classList.add('hidden');
    vStage.replaceChildren();
    const g = viewerGeom();

    if (fromEl) {
      const fr = fromEl.getBoundingClientRect();
      const rot = parseFloat(fromEl.style.getPropertyValue('--r')) || 0;
      fromEl.remove();
      if (!pile.children.length) $('#inboxEmpty').classList.remove('hidden');
      const target = { x: g.left + g.w / 2, y: g.top + (3 * g.h) / 4, w: g.w / 2, h: g.h / 4 };
      const fly = makeFolded(target);
      fly.style.position = 'absolute';
      vStage.append(fly);
      const sx = fr.width / target.w, sy = fr.height / target.h;
      const dx = fr.left + fr.width / 2 - (target.x + target.w / 2);
      const dy = fr.top + fr.height / 2 - (target.y + target.h / 2);
      await done(fly.animate(
        [{ transform: `translate(${dx}px, ${dy}px) rotate(${rot}deg) scale(${sx}, ${sy})` }, { transform: 'none' }],
        { duration: 420, easing: 'cubic-bezier(.3,.8,.3,1)', fill: 'both' }
      ), 420);
      const wrap = el('div', 'fwrap');
      place(wrap, g.left, g.top, g.w, g.h);
      vStage.replaceChildren(wrap);
      await foldSeq(wrap, g.w, g.h, n.image, true);
    }
    const sheet = makeSheet(g.w, g.h, n.image);
    sheet.classList.add('viewer-sheet');
    place(sheet, g.left, g.top, g.w, g.h);
    vStage.replaceChildren(sheet);

    const who = n.dir === 'in' ? `来自 ${n.fromName}` : n.dir === 'out' ? `传给 ${n.toName}` : '我的草稿';
    $('#viewerMeta').textContent = `${who} · ${fmtTime(n.time)}`;
    const canReply = n.dir === 'in' && state.roster.some((r) => r.id === n.from);
    $('#vReply').classList.toggle('hidden', !canReply);
    $('#vReply').textContent = n.dir === 'draft' ? '接着写' : '回一张';
    if (n.dir === 'draft') $('#vReply').classList.remove('hidden');
    vBar.style.top = g.top + g.h + 18 + 'px';
    vBar.classList.remove('hidden');
  }
  function closeViewer() {
    viewer.classList.add('hidden');
    vStage.replaceChildren();
    viewing = null;
  }
  $('#vClose').onclick = closeViewer;
  $('#vSave').onclick = () => viewing && saveNoteFile(viewing);
  $('#vReply').onclick = async () => {
    const n = viewing;
    if (!n) return;
    closeViewer();
    closeDrawer();
    if (n.dir === 'draft') {
      pushUndo();
      pctx.clearRect(0, 0, W, H);
      pctx.drawImage(await loadImg(n.image), 0, 0, W, H);
      updateHint();
      toast('草稿拿出来了，接着写吧');
      return;
    }
    state.target = n.from;
    renderSeats();
    toast(`给 ${n.fromName} 回一张吧`);
  };
  viewer.addEventListener('click', (e) => {
    if (e.target === vStage && !vBar.classList.contains('hidden')) closeViewer();
  });

  // ============ 抽屉面板 ============
  let drawerFilter = 'all';
  function openDrawer() {
    $('#drawer').classList.add('open');
    $('#drawerMask').classList.add('open');
    $('#drawer').setAttribute('aria-hidden', 'false');
    renderDrawer();
  }
  function closeDrawer() {
    $('#drawer').classList.remove('open');
    $('#drawerMask').classList.remove('open');
    $('#drawer').setAttribute('aria-hidden', 'true');
  }
  $('#drawerBtn').onclick = openDrawer;
  $('#drawerClose').onclick = closeDrawer;
  $('#drawerMask').onclick = closeDrawer;
  $('#drawerTabs').onclick = (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    drawerFilter = b.dataset.f;
    document.querySelectorAll('#drawerTabs button').forEach((x) => x.classList.toggle('active', x === b));
    renderDrawer();
  };
  async function renderDrawer() {
    const list = $('#drawerList');
    let notes = [];
    try { notes = await DB.all(); } catch {}
    notes.sort((a, b) => b.time - a.time);
    $('#drawerCount').textContent = notes.length;
    if (drawerFilter !== 'all') notes = notes.filter((n) => n.dir === drawerFilter);
    list.replaceChildren();
    if (!notes.length) {
      list.append(el('div', 'drawer-empty', { textContent: '这一格空空的' }));
      return;
    }
    for (const n of notes) {
      const card = el('div', 'dcard');
      const th = el('button', 'dthumb paper-face');
      th.type = 'button';
      th.style.setProperty('--r', (hue(n.id) % 7) - 3 + 'deg');
      th.append(el('img', null, { src: n.image, loading: 'lazy' }));
      th.onclick = () => openNote(n, null);
      const meta = el('div', 'dmeta');
      const tag = { in: '收到', out: '送出', draft: '草稿' }[n.dir];
      const who = n.dir === 'in' ? n.fromName : n.dir === 'out' ? '给 ' + n.toName : n.fromName;
      meta.append(el('span', 'tag', { textContent: tag }), el('b', null, { textContent: who }), el('br'), document.createTextNode(fmtTime(n.time)));
      const btns = el('div', 'dbtns');
      const bSave = el('button', null, { type: 'button', textContent: '存图' });
      bSave.onclick = () => saveNoteFile(n);
      const bDel = el('button', null, { type: 'button', textContent: '扔掉' });
      bDel.onclick = async () => {
        if (!confirm('确定把这张纸条扔掉吗？扔了就找不回来了。')) return;
        await DB.del(n.id);
        renderDrawer();
      };
      btns.append(bSave, bDel);
      card.append(th, meta, btns);
      list.append(card);
    }
  }

  // ============ 座位 / 同学 ============
  function others() {
    return state.roster.filter((r) => r.id !== state.id);
  }
  function setRoster(list) {
    state.roster = list;
    const o = others();
    const valid = state.target === 'all' ? o.length > 1 : o.some((r) => r.id === state.target);
    if (!valid) state.target = o.length ? o[0].id : null;
    for (const id of [...state.writingIds]) if (!o.some((r) => r.id === id)) state.writingIds.delete(id);
    renderSeats();
  }
  function renderSeats() {
    const box = $('#seats');
    box.replaceChildren();
    const me = el('div', 'seat me');
    me.append(el('span', 'avatar', { textContent: (state.name || '我').slice(0, 1) }), el('span', null, { textContent: `${state.name}（我）` }));
    box.append(me);
    const o = others();
    o.forEach((c, i) => {
      const b = el('button', 'seat');
      b.type = 'button';
      b.dataset.id = c.id;
      b.style.setProperty('--r', ((i % 3) - 1) * 1.5 + 'deg');
      const av = el('span', 'avatar', { textContent: c.name.slice(0, 1) });
      av.style.setProperty('--av', `hsl(${hue(c.name)} 45% 48%)`);
      b.append(av, el('span', null, { textContent: c.name }));
      if (state.writingIds.has(c.id)) b.append(el('span', 'writing', { textContent: '✎ 在写…' }));
      if (state.target === c.id) b.classList.add('selected');
      b.title = `把纸条传给 ${c.name}`;
      b.onclick = () => { state.target = c.id; renderSeats(); };
      box.append(b);
    });
    if (o.length > 1) {
      const all = el('button', 'seat all');
      all.type = 'button';
      all.append(el('span', 'avatar', { textContent: '班' }), el('span', null, { textContent: '全班传阅' }));
      all.querySelector('.avatar').style.setProperty('--av', '#b08a3c');
      if (state.target === 'all') all.classList.add('selected');
      all.onclick = () => { state.target = 'all'; renderSeats(); };
      box.append(all);
    }
    if (!o.length) {
      const empty = el('button', 'seat empty', { type: 'button', textContent: '旁边的座位还空着 · 点我复制邀请链接' });
      empty.onclick = copyInvite;
      box.append(empty);
    }
    updateThrowBtn();
  }
  function updateThrowBtn() {
    const sub = $('#throwTo');
    if (!state.target) sub.textContent = '先等同学进教室';
    else sub.textContent = '传给 ' + (state.target === 'all' ? '全班' : nameOf(state.target));
    throwBtn.disabled = state.busy;
  }

  // ============ 邀请 ============
  function inviteLink() {
    let origin = location.origin;
    const local = /^(localhost|127\.0\.0\.1|\[::1\]|192\.168\.|10\.|172\.)/.test(location.hostname);
    if (local && state.publicUrl) return `${state.publicUrl}/?room=${encodeURIComponent(state.room)}`;
    if (/^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname) && state.lan.length) {
      origin = `${location.protocol}//${state.lan[0]}${location.port ? ':' + location.port : ''}`;
    }
    return `${origin}${location.pathname}?room=${encodeURIComponent(state.room)}`;
  }
  async function copyInvite() {
    try {
      const d = await fetch('/info').then((r) => r.json());
      state.publicUrl = (d.publicUrl || '').replace(/\/$/, '');
    } catch {}
    const link = inviteLink();
    let ok = false;
    try {
      await navigator.clipboard.writeText(link);
      ok = true;
    } catch {
      const ta = el('textarea', null, { value: link });
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.append(ta);
      ta.select();
      try { ok = document.execCommand('copy'); } catch {}
      ta.remove();
    }
    if (ok) toast('邀请链接已复制，发给同桌吧');
    else prompt('复制这个链接发给同学：', link);
  }
  $('#inviteBtn').onclick = copyInvite;

  // ============ 声音开关 ============
  const muteBtn = $('#muteBtn');
  function renderMute() { muteBtn.textContent = state.muted ? '🔇' : '🔊'; }
  muteBtn.onclick = () => {
    state.muted = !state.muted;
    localStorage.setItem('pn-muted', state.muted ? '1' : '0');
    renderMute();
  };
  renderMute();

  // ============ 联机 ============
  function connect() {
    const q = new URLSearchParams({ room: state.room, name: state.name, id: state.id });
    const es = new EventSource('/events?' + q);
    const conn = $('#conn');
    es.addEventListener('hello', (e) => {
      const d = JSON.parse(e.data);
      conn.classList.add('on');
      conn.title = '已连上';
      setRoster(d.roster);
    });
    es.addEventListener('roster', (e) => {
      const d = JSON.parse(e.data);
      setRoster(d.roster);
      if (d.joined) toast(`${d.joined} 走进了教室`);
      if (d.left) toast(`${d.left} 离开了教室`);
    });
    es.addEventListener('status', (e) => {
      const d = JSON.parse(e.data);
      if (d.writing) state.writingIds.add(d.id);
      else state.writingIds.delete(d.id);
      renderSeats();
    });
    es.addEventListener('note', (e) => receiveNote(JSON.parse(e.data)));
    es.onerror = () => {
      conn.classList.remove('on');
      conn.title = '断线了，正在重连…';
    };
  }

  // ============ 进教室 ============
  const params = new URLSearchParams(location.search);
  const nameIn = $('#nameIn'), roomIn = $('#roomIn');
  const randRoom = () => String(Math.floor(1000 + Math.random() * 9000));
  nameIn.value = localStorage.getItem('pn-name') || '';
  roomIn.value = params.get('room') || randRoom();
  $('#rollRoom').onclick = () => { roomIn.value = randRoom(); };
  setTimeout(() => (nameIn.value ? roomIn : nameIn).focus(), 50);
  if (params.get('room') && nameIn.value) setTimeout(() => nameIn.focus(), 60);

  fetch('/info').then((r) => r.json()).then((d) => { state.lan = d.lan || []; state.publicUrl = (d.publicUrl || '').replace(/\/$/, ''); }).catch(() => {});

  $('#lobbyForm').onsubmit = (e) => {
    e.preventDefault();
    const name = nameIn.value.trim().slice(0, 12);
    const room = roomIn.value.trim().replace(/[^\w一-龥-]/g, '').slice(0, 20);
    if (!name) return nameIn.focus();
    if (!room) { toast('教室号只能用字母、数字或中文'); return roomIn.focus(); }
    state.name = name;
    state.room = room;
    localStorage.setItem('pn-name', name);
    history.replaceState(null, '', `?room=${encodeURIComponent(room)}`);
    $('#roomCode').textContent = room;
    updateTitle();
    done($('#lobby').animate([{ opacity: 1 }, { opacity: 0 }], { duration: 250, fill: 'forwards' }), 250).then(() => $('#lobby').remove());
    renderSeats();
    connect();
    // 预热音频（需要一次用户手势）
    try { actx = actx || new (window.AudioContext || window.webkitAudioContext)(); } catch {}
  };

  renderSeats();
  refreshDrawerCount();
})();
