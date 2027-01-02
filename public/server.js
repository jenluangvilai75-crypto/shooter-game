const http = require('http');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const W = 1600, H = 1000, R = 22, MAX = 10, GOAL = 10;
const WALLS = [
  [350, 220, 200, 50], [1050, 220, 200, 50], [350, 730, 200, 50], [1050, 730, 200, 50],
  [775, 380, 50, 240], [180, 440, 50, 120], [1370, 440, 50, 120]
];
const SPAWNS = [[90, 90], [1510, 910], [1510, 90], [90, 910], [800, 110], [800, 890], [90, 500], [1510, 500], [620, 500], [980, 500]];
const COLORS = ['#4cc9f0','#f72585','#ffd60a','#80ed99','#ff8800','#b388ff','#ff4d4d','#2ec4b6','#f1f5f9','#a3e635'];

const server = http.createServer((req, res) => {
  const files = { '/': ['index.html', 'text/html'], '/manifest.json': ['manifest.json', 'application/manifest+json'] };
  files['/party'] = files['/party/'] = files['/party.html'] = ['party.html', 'text/html']; // ເກມປາຕີ້
  for (const n of ['three.module.js', 'three.core.js'])
    files['/' + n] = ['../node_modules/three/build/' + n, 'text/javascript'];
  const f = files[req.url.split('?')[0]];
  if (!f) { res.writeHead(404); return res.end(); }
  const headers = { 'Content-Type': f[1] + '; charset=utf-8', 'Cache-Control': 'no-cache' };
  const file = fs.createReadStream(path.join(__dirname, 'public', f[0]));
  // ໄຟລ໌ປາຕີ້ໃຫຍ່ ບີບອັດໃຫ້ໂຫຼດໄວໃນມືຖື
  if (f[0] === 'party.html' && /\bgzip\b/.test(req.headers['accept-encoding'] || '')) {
    res.writeHead(200, { ...headers, 'Content-Encoding': 'gzip' });
    return file.pipe(zlib.createGzip()).pipe(res);
  }
  res.writeHead(200, headers);
  file.pipe(res);
});

const rooms = new Map();
let nextId = 1;

const hitWall = (x, y, r) => WALLS.some(([wx, wy, ww, wh]) => {
  const dx = x - Math.max(wx, Math.min(x, wx + ww));
  const dy = y - Math.max(wy, Math.min(y, wy + wh));
  return dx * dx + dy * dy < r * r;
});

// ເລືອກຈຸດເກີດທີ່ໄກຈາກຄົນອື່ນທີ່ສຸດ
function spawn(room, p) {
  const others = [...room.players.values()].filter(o => o !== p && o.hp > 0);
  const score = ([x, y]) => Math.min(9999, ...others.map(o => Math.hypot(o.x - x, o.y - y)));
  const [x, y] = [...SPAWNS].sort((a, b) => score(b) - score(a))[0];
  Object.assign(p, { x, y, hp: 100, cool: 0, safe: 1.5 });
}

function addPlayer(room, name, bot) {
  const used = new Set([...room.players.values()].map(p => p.color));
  const p = { id: nextId++, name, bot, color: COLORS.find(c => !used.has(c)), k: 0, d: 0,
    mx: 0, my: 0, ax: 1, ay: 0, fire: false, x: 0, y: 0, hp: 0 };
  room.players.set(p.id, p);
  if (room.phase === 'wait') spawn(room, p); // ເຂົ້າກາງຮອບ: ລໍຖ້າຮອບໜ້າ
  return p;
}

// ເຕີມບອທ໌ໃຫ້ຄົບ 4 ຕົວລະຄອນ, ບອທ໌ອອກເມື່ອຄົນເຂົ້າ
function balanceBots(room) {
  const all = [...room.players.values()];
  const humans = all.filter(p => !p.bot).length;
  const bots = all.filter(p => p.bot);
  const want = room.bots && humans === 1 ? 3 : 0;
  while (bots.length > want) room.players.delete(bots.pop().id);
  for (let i = bots.length; i < want; i++) addPlayer(room, 'Bot ' + (i + 1), true);
}

function think(room, b) {
  let target, best = 1e9;
  for (const o of room.players.values()) {
    const d = Math.hypot(o.x - b.x, o.y - b.y);
    if (o !== b && o.hp > 0 && d < best) { best = d; target = o; }
  }
  if (!target) { b.fire = false; b.mx = b.my = 0; return; }
  const a = Math.atan2(target.y - b.y, target.x - b.x);
  const err = (Math.random() - 0.5) * 0.35;
  b.ax = Math.cos(a + err); b.ay = Math.sin(a + err);
  let clear = true;
  for (let t = 0.1; t < 1; t += 0.05)
    if (hitWall(b.x + (target.x - b.x) * t, b.y + (target.y - b.y) * t, 5)) clear = false;
  b.fire = clear && best < 550;
  b.turn = (b.turn || 0) - 1;
  if (b.turn <= 0) { b.turn = 30; b.side = (Math.random() - 0.5) * 2.5; }
  const m = a + (clear && best < 250 ? Math.PI / 2 : b.side);
  b.mx = Math.cos(m) * 0.7; b.my = Math.sin(m) * 0.7;
}

const ROUNDS = 10, ROUND_TIME = 60;

function startRound(room) {
  room.phase = 'play'; room.round++; room.time = ROUND_TIME; room.shots = []; room.msg = '';
  for (const p of room.players.values()) p.hp = 0;
  for (const p of room.players.values()) spawn(room, p);
}
function startMatch(room) {
  room.round = 0;
  for (const p of room.players.values()) p.k = p.d = 0;
  startRound(room);
}
function toLobby(room) {
  room.phase = 'wait'; room.round = 0; room.shots = []; room.msg = '';
  for (const p of room.players.values()) { p.k = p.d = 0; if (p.hp <= 0) spawn(room, p); }
}
function endRound(room) {
  const alive = [...room.players.values()].filter(p => p.hp > 0);
  const winner = alive.length === 1 ? alive[0] : null;
  if (winner) winner.k += 3;
  room.msg = winner ? winner.name + ' ຊະນະຮອບນີ້! +3' : 'ສະເໝີ';
  room.phase = room.round >= ROUNDS ? 'end' : 'break';
  room.time = room.phase === 'end' ? 15 : 4;
}

function step(room, dt) {
  if (room.phase === 'break' || room.phase === 'end') {
    room.time -= dt;
    if (room.time <= 0) room.phase === 'end' ? toLobby(room) : startRound(room);
    return;
  }
  const play = room.phase === 'play';
  for (const p of room.players.values()) {
    if (p.hp <= 0) continue;
    if (p.bot) think(room, p);
    p.safe -= dt; p.cool -= dt;
    const nx = Math.max(R, Math.min(W - R, p.x + p.mx * 280 * dt));
    if (!hitWall(nx, p.y, R)) p.x = nx;
    const ny = Math.max(R, Math.min(H - R, p.y + p.my * 280 * dt));
    if (!hitWall(p.x, ny, R)) p.y = ny;
    if (play && p.fire && p.cool <= 0) {
      p.cool = p.bot ? 0.45 : 0.25; p.safe = 0;
      room.shots.push({ x: p.x, y: p.y, vx: p.ax * 800, vy: p.ay * 800, owner: p.id, life: 0.9 });
    }
  }
  room.shots = room.shots.filter(s => {
    s.life -= dt;
    for (let i = 0; i < 3; i++) { // ແບ່ງເປັນ 3 ຂັ້ນ ກັນລູກປືນທະລຸ
      s.x += s.vx * dt / 3; s.y += s.vy * dt / 3;
      if (s.x < 0 || s.x > W || s.y < 0 || s.y > H || hitWall(s.x, s.y, 4)) return false;
      for (const p of room.players.values()) {
        if (p.id === s.owner || p.hp <= 0 || Math.hypot(p.x - s.x, p.y - s.y) > R + 4) continue;
        if (p.safe > 0) return false;
        p.hp -= 20;
        if (p.hp <= 0) {
          p.hp = 0; p.d++;
          const killer = room.players.get(s.owner);
          if (killer) killer.k++;
        }
        return false;
      }
    }
    return s.life > 0;
  });
  if (!play) return;
  room.time -= dt;
  if (room.time <= 0 || [...room.players.values()].filter(p => p.hp > 0).length <= 1) endRound(room);
}

const wss = new WebSocketServer({ server, maxPayload: 512 });

const unit = (x, y) => {
  x = Number(x) || 0; y = Number(y) || 0;
  const l = Math.hypot(x, y);
  return l > 1 ? [x / l, y / l] : [x, y];
};

wss.on('connection', ws => {
  let room, me;
  ws.alive = true;
  ws.on('pong', () => { ws.alive = true; });
  ws.on('error', () => {});
  ws.on('message', raw => {
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    if (!m) return;
    if (m.t === 'join' && !me) {
      const code = String(m.room || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6) || 'LAO';
      room = rooms.get(code);
      if (!room) rooms.set(code, room = { code, players: new Map(), clients: new Set(), shots: [], phase: 'wait', round: 0, time: 0, msg: '', bots: m.bots === true });
      if (room.clients.size >= MAX) { ws.send(JSON.stringify({ t: 'full' })); return ws.close(); }
      // ເອົາບອທ໌ອອກກ່ອນ ເພື່ອໃຫ້ມີບ່ອນຫວ່າງ
      for (const p of room.players.values()) if (p.bot) room.players.delete(p.id);
      me = addPlayer(room, String(m.name || '').trim().slice(0, 12) || 'Player', false);
      room.clients.add(ws);
      const hadBots = room.bots && room.clients.size === 2;
      balanceBots(room);
      if (hadBots) toLobby(room); // ໝູ່ເຂົ້າມາ: ຕັດບອທ໌ ແລະ ເລີ່ມໃໝ່
      ws.send(JSON.stringify({ t: 'hi', id: me.id, room: code, W, H, walls: WALLS, goal: GOAL }));
    } else if (m.t === 'start' && me) {
      if (room.phase === 'wait' && room.clients.values().next().value === ws && room.players.size > 1) startMatch(room);
    } else if (m.t === 'in' && me) {
      [me.mx, me.my] = unit(m.mx, m.my);
      me.fire = m.fire === true;
      const [ax, ay] = unit(m.ax, m.ay), l = Math.hypot(ax, ay);
      if (l > 0.1) { me.ax = ax / l; me.ay = ay / l; }
    }
  });
  ws.on('close', () => {
    if (!me) return;
    room.players.delete(me.id);
    room.clients.delete(ws);
    if (!room.clients.size) rooms.delete(room.code);
    else {
      balanceBots(room);
      if (room.players.size < 2) toLobby(room);
    }
  });
});

let last = Date.now(), tick = 0;
setInterval(() => {
  const now = Date.now(), dt = Math.min(0.05, (now - last) / 1000);
  last = now; tick++;
  for (const room of rooms.values()) {
    step(room, dt);
    if (tick % 2) continue;
    const msg = JSON.stringify({
      t: 's', phase: room.phase, round: room.round, time: Math.ceil(room.time), msg: room.msg,
      host: [...room.players.values()].find(p => !p.bot)?.id,
      p: [...room.players.values()].map(p => [p.id, p.name, p.color, Math.round(p.x), Math.round(p.y), p.hp, p.k, p.d, +p.ax.toFixed(2), +p.ay.toFixed(2), p.safe > 0 ? 1 : 0]),
      b: room.shots.map(s => [Math.round(s.x), Math.round(s.y)])
    });
    for (const ws of room.clients) if (ws.readyState === 1 && ws.bufferedAmount < 65536) ws.send(msg);
  }
}, 1000 / 60);

setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.alive) { ws.terminate(); continue; }
    ws.alive = false; ws.ping();
  }
}, 10000);

server.listen(PORT, () => console.log('ເກມເປີດແລ້ວ: http://localhost:' + PORT));
