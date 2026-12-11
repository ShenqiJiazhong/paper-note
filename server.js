// 传纸条 · 联机服务器（零依赖，只需要 Node.js）
// 运行：node server.js   然后浏览器打开 http://localhost:3000
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC = path.join(__dirname, 'public');
const MAX_BODY = 4 * 1024 * 1024; // 一张纸条最多 4MB

/** rooms: 教室号 -> Map(id -> { id, name, res }) */
const rooms = new Map();

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
};

const cleanRoom = (s) => String(s || '').trim().slice(0, 20).replace(/[^\w一-龥-]/g, '');
const cleanName = (s) => String(s || '').trim().replace(/[\r\n]/g, '').slice(0, 12) || '匿名同学';

function sse(res, event, data) {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}
function roster(room) {
  const m = rooms.get(room);
  return m ? [...m.values()].map((c) => ({ id: c.id, name: c.name })) : [];
}
function broadcast(room, event, data, exceptId) {
  const m = rooms.get(room);
  if (!m) return;
  for (const c of m.values()) if (c.id !== exceptId) sse(c.res, event, data);
}
function json(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (d) => {
      size += d.length;
      if (size > MAX_BODY) {
        reject(new Error('too large'));
        req.destroy();
      } else chunks.push(d);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });
}
function lanAddresses() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) if (a.family === 'IPv4' && !a.internal) out.push(a.address);
  }
  return out;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');

  // —— 实时通道：Server-Sent Events ——
  if (req.method === 'GET' && url.pathname === '/events') {
    const room = cleanRoom(url.searchParams.get('room'));
    const id = String(url.searchParams.get('id') || '').slice(0, 40);
    const name = cleanName(url.searchParams.get('name'));
    if (!room || !id) return json(res, 400, { ok: false });

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write('retry: 2000\n\n');

    if (!rooms.has(room)) rooms.set(room, new Map());
    const m = rooms.get(room);
    const old = m.get(id);
    if (old) {
      try { old.res.end(); } catch {}
    }
    const client = { id, name, res };
    m.set(id, client);
    sse(res, 'hello', { you: id, roster: roster(room) });
    broadcast(room, 'roster', { roster: roster(room), joined: old ? null : name }, id);

    const hb = setInterval(() => res.write(': hb\n\n'), 20000);
    req.on('close', () => {
      clearInterval(hb);
      if (m.get(id) !== client) return; // 已被同 id 的新连接替换
      m.delete(id);
      if (!m.size) rooms.delete(room);
      else broadcast(room, 'roster', { roster: roster(room), left: name });
    });
    return;
  }

  // —— 发纸条 / 发"正在写"状态 ——
  if (req.method === 'POST' && (url.pathname === '/send' || url.pathname === '/status')) {
    let body;
    try {
      body = await readBody(req);
    } catch {
      return json(res, 413, { ok: false, error: 'bad body' });
    }
    const room = cleanRoom(body.room);
    const m = rooms.get(room);
    const from = m && m.get(String(body.from || ''));
    if (!from) return json(res, 403, { ok: false, error: 'not in room' });

    if (url.pathname === '/status') {
      broadcast(room, 'status', { id: from.id, name: from.name, writing: !!body.writing }, from.id);
      return json(res, 200, { ok: true });
    }

    const image = String(body.image || '');
    if (!image.startsWith('data:image/png;base64,')) return json(res, 400, { ok: false, error: 'bad image' });
    const toAll = body.to === 'all';
    const note = {
      id: crypto.randomUUID(),
      from: from.id,
      fromName: from.name,
      toAll,
      image,
      time: Date.now(),
    };
    let delivered = 0;
    for (const c of m.values()) {
      if (c.id === from.id) continue;
      if (toAll || c.id === body.to) {
        sse(c.res, 'note', note);
        delivered++;
      }
    }
    return json(res, 200, { ok: true, delivered, id: note.id });
  }

  if (req.method === 'GET' && url.pathname === '/info') {
    return json(res, 200, { lan: lanAddresses(), port: PORT, publicUrl: module.exports.publicUrl || process.env.PUBLIC_URL || '' });
  }

  // —— 静态文件 ——
  if (req.method === 'GET' || req.method === 'HEAD') {
    let p;
    try {
      p = decodeURIComponent(url.pathname);
    } catch {
      return json(res, 400, { ok: false });
    }
    if (p === '/') p = '/index.html';
    const file = path.normalize(path.join(PUBLIC, p));
    if (!file.startsWith(PUBLIC)) return json(res, 403, { ok: false });
    fs.readFile(file, (err, data) => {
      if (err) return json(res, 404, { ok: false, error: 'not found' });
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
      res.end(req.method === 'HEAD' ? undefined : data);
    });
    return;
  }

  json(res, 405, { ok: false });
});

module.exports = { server, publicUrl: '' };

server.listen(PORT, () => {
  console.log(`\n  传纸条已开张 ✎`);
  console.log(`  本机打开:   http://localhost:${PORT}`);
  for (const ip of lanAddresses()) console.log(`  同学打开:   http://${ip}:${PORT}   (同一局域网)`);
  console.log('');
});
