'use strict';
/*
 * Bear Ferris Wheel — game server + admin panel
 * Rounds: betting (default 30s) -> result/spin (default 8s) -> next round
 * Real coins: APP_API_URL callbacks (debit/credit/balance). Demo wallet otherwise.
 */
const express = require('express');
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Server } = require('socket.io');

// ---------- tiny .env loader (no extra dependency) ----------
try {
  const envPath = path.join(__dirname, '.env');
  if (fs.existsSync(envPath)) {
    for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/i);
      if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  }
} catch (e) { /* ignore */ }

const PORT = Number(process.env.PORT || 3000);
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'change-me';
const DEMO_MODE = String(process.env.DEMO_MODE || '1') !== '0';
const APP_API_URL = (process.env.YOSHI_API_URL || process.env.APP_API_URL || '').replace(/\/$/, '');
const YOSHI_RECORD_URL = process.env.YOSHI_RECORD_URL || ''; // e.g. https://admin.yoshivoice.com/api/games/record (developer confirm karega)
const APP_API_SECRET = process.env.YOSHI_API_SECRET || process.env.APP_API_SECRET || '';
const APP_AUTH_URL = process.env.APP_AUTH_URL || '';

// ---------- game definition ----------
const ITEMS = {
  chicken: { label: 'Chicken', multiplier: 45, side: 'pizza' },
  fish:    { label: 'Fish',    multiplier: 25, side: 'pizza' },
  meat:    { label: 'Meat',    multiplier: 15, side: 'pizza' },
  shrimp:  { label: 'Shrimp',  multiplier: 10, side: 'pizza' },
  tomato:  { label: 'Tomato',  multiplier: 5,  side: 'salad' },
  carrot:  { label: 'Carrot',  multiplier: 5,  side: 'salad' },
  corn:    { label: 'Corn',    multiplier: 3,  side: 'salad' },
  cabbage: { label: 'Cabbage', multiplier: 2,  side: 'salad' },
};
const SIDES = ['salad', 'pizza']; // salad = veg items, pizza = non-veg items

const DEFAULT_SETTINGS = {
  gameOn: true,
  bettingSeconds: Number(process.env.BETTING_SECONDS || 30),
  resultSeconds: Number(process.env.RESULT_SECONDS || 8),
  chips: [1000, 5000, 10000, 100000],
  minBet: 1000,
  maxBetPerItem: 1000000,
  // RTP = total bet ka kitna % wapas users ko jaye (long term target).
  // 85 matlab company profit target ~15%. 100 = pura wapas, 70 = zyada profit.
  targetRtp: 85,
  // 0 = pure random (koi control nahi), 100 = sakht profit control
  profitControlStrength: 70,
  // Salad/Pizza side bet multiplier + pool
  sideMultiplier: 2,
  poolPercent: 5,          // har bet ka itna % pool me jayega
  maxPayoutPerRound: 0,    // 0 = unlimited
  demoStartingCoins: 100000,
};

// ---------- persistence (JSON file; bade scale par DB lagana hoga) ----------
const DATA_FILE = path.join(__dirname, 'data.json');
let db = { settings: { ...DEFAULT_SETTINGS }, pool: 0, roundSeq: 0, rounds: [], users: {}, pendingRecords: [] };
try {
  if (fs.existsSync(DATA_FILE)) {
    const loaded = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    db = { ...db, ...loaded, settings: { ...DEFAULT_SETTINGS, ...(loaded.settings || {}) } };
  }
} catch (e) { console.error('data.json load fail, fresh start', e.message); }
let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try { fs.writeFileSync(DATA_FILE, JSON.stringify(db, null, 2)); } catch (e) { console.error('save fail', e.message); }
  }, 200);
}

// ---------- helpers ----------
const now = () => Date.now();
const uid = () => crypto.randomBytes(8).toString('hex');
function cleanId(v) { return String(v || '').trim().slice(0, 64); }
function demoUser(userId, name) {
  if (!db.users[userId]) db.users[userId] = { userId, name: name || userId, balance: db.settings.demoStartingCoins, totalBet: 0, totalWin: 0, createdAt: now() };
  if (name) db.users[userId].name = String(name).slice(0, 40);
  return db.users[userId];
}

// ---------- app backend callbacks (real coins) ----------
async function appCallback(pathname, body) {
  const res = await fetch(APP_API_URL + pathname, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Game-Secret': APP_API_SECRET },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.ok === false) throw new Error(data.error || ('App API error ' + res.status));
  return data; // expected: { ok:true, balance: 12345 }
}
async function getBalance(userId, name) {
  if (APP_API_URL) { const d = await appCallback('/game/balance', { userId }); return Number(d.balance || 0); }
  return demoUser(userId, name).balance;
}
async function debit(userId, name, amount, ref) {
  if (APP_API_URL) { const d = await appCallback('/game/debit', { userId, amount, ref, game: 'bear-ferris' }); return Number(d.balance || 0); }
  const u = demoUser(userId, name);
  if (u.balance < amount) throw new Error('Insufficient coins');
  u.balance -= amount; u.totalBet += amount; save();
  return u.balance;
}
async function credit(userId, amount, ref) {
  if (amount <= 0) return getBalance(userId);
  if (APP_API_URL) { const d = await appCallback('/game/credit', { userId, amount, ref, game: 'bear-ferris' }); return Number(d.balance || 0); }
  const u = demoUser(userId);
  u.balance += amount; u.totalWin += amount; save();
  return u.balance;
}

// ---------- auth (placeholder — developer apna token system jodega) ----------
async function verifyToken(req) {
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '') || req.body?.token || req.query?.token || '';
  const userId = cleanId(req.body?.userId || req.query?.userId);
  if (!userId) return { ok: false, error: 'userId required' };
  if (APP_AUTH_URL) {
    try {
      const res = await fetch(APP_AUTH_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token, userId }) });
      const d = await res.json().catch(() => ({}));
      if (!res.ok || d.ok === false) return { ok: false, error: 'Invalid token' };
      return { ok: true, userId: cleanId(d.userId || userId), name: d.name || req.body?.name || '' };
    } catch (e) { return { ok: false, error: 'Auth server unreachable' }; }
  }
  if (!DEMO_MODE && !token) return { ok: false, error: 'token required' };
  return { ok: true, userId, name: req.body?.name || req.query?.name || '' };
}


// ---------- YOSHI panel Games / User Game Record integration ----------
// Har bet ka ek record banta hai, settlement ke baad YOSHI panel ko bheja jata hai.
// Format: user, game, round, bet, result, settlement (panel ke User Game Record jaisa)
function gameRecord(roundObj, bet, resultItem) {
  return {
    recordId: 'bear-ferris:' + roundObj.id + ':' + bet.id,
    user: { id: bet.userId, name: bet.name },
    game: { code: 'bear_ferris_wheel', name: 'Bear Ferris Wheel' },
    round: { id: roundObj.id, startedAt: new Date(roundObj.createdAt).toISOString(),
             settledAt: new Date(now()).toISOString() },
    bet: { item: bet.item, amount: bet.amount, multiplier: ITEMS[bet.item] ? ITEMS[bet.item].multiplier : db.settings.sideMultiplier,
           placedAt: new Date(bet.at).toISOString() },
    result: { item: resultItem, label: ITEMS[resultItem].label, side: ITEMS[resultItem].side },
    settlement: { winAmount: bet.win || 0, profit: (bet.win || 0) - bet.amount,
                  status: (bet.win || 0) > 0 ? 'WIN' : 'LOSE',
                  balanceAfter: bet.balanceAfter ?? null },
  };
}
async function sendRecordToYoshi(record) {
  const url = YOSHI_RECORD_URL || (APP_API_URL ? APP_API_URL + '/games/record' : '');
  if (!url) return false; // integration URL set nahi hai — record local history me rahega
  const res = await fetch(url, { method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Game-Secret': APP_API_SECRET },
    body: JSON.stringify(record) });
  if (!res.ok) throw new Error('YOSHI record API ' + res.status);
  return true;
}
async function flushPendingRecords() {
  if (!db.pendingRecords.length) return;
  const left = [];
  for (const rec of db.pendingRecords) {
    try { await sendRecordToYoshi(rec); } catch (e) { left.push(rec); }
  }
  db.pendingRecords = left.slice(-1000); save();
}
setInterval(() => flushPendingRecords().catch(() => {}), 60000);

// ---------- round engine ----------
let round = null; // { id, phase:'betting'|'result', endsAt, bets:[], result, createdAt }
function publicState() {
  const totals = {};
  for (const k of [...Object.keys(ITEMS), ...SIDES]) totals[k] = 0;
  let totalBet = 0;
  if (round) for (const b of round.bets) { totals[b.item] += b.amount; totalBet += b.amount; }
  return {
    gameOn: db.settings.gameOn,
    items: ITEMS, sides: SIDES, chips: db.settings.chips,
    minBet: db.settings.minBet, maxBetPerItem: db.settings.maxBetPerItem,
    pool: Math.floor(db.pool),
    round: round ? {
      id: round.id, phase: round.phase, endsAt: round.endsAt,
      secondsLeft: Math.max(0, Math.ceil((round.endsAt - now()) / 1000)),
      totals, totalBet, betCount: round.bets.length,
      result: round.phase === 'result' ? round.result : null,
    } : null,
    serverTime: now(),
  };
}

function payoutFor(itemKey, bets) {
  // Agar result itemKey aaye to kul kitna dena padega (side bets + pool share samet)
  const side = ITEMS[itemKey].side;
  let pay = 0, sideStake = 0;
  for (const b of bets) {
    if (b.item === itemKey) pay += b.amount * ITEMS[itemKey].multiplier;
    if (b.item === side) { pay += b.amount * db.settings.sideMultiplier; sideStake += b.amount; }
  }
  if (sideStake > 0) pay += Math.floor(db.pool); // pool jeetne wali side me bantta hai
  return pay;
}

function pickResult(bets) {
  const keys = Object.keys(ITEMS);
  const totalBet = bets.reduce((s, b) => s + b.amount, 0);
  // Base (fair-ish) weights: 1/multiplier
  const weights = keys.map(k => 1 / ITEMS[k].multiplier);
  if (totalBet > 0 && db.settings.profitControlStrength > 0) {
    const targetPayout = totalBet * (db.settings.targetRtp / 100);
    const strength = db.settings.profitControlStrength / 100; // 0..1
    keys.forEach((k, i) => {
      const pay = payoutFor(k, bets);
      // payout target se jitna zyada, weight utna kam (strength ke hisab se)
      const ratio = (pay + 1) / (targetPayout + 1);
      weights[i] *= Math.pow(1 / ratio, strength * 2);
      if (db.settings.maxPayoutPerRound > 0 && pay > db.settings.maxPayoutPerRound) weights[i] *= 0.01;
    });
  }
  const sum = weights.reduce((a, b) => a + b, 0);
  let r = Math.random() * sum;
  for (let i = 0; i < keys.length; i++) { r -= weights[i]; if (r <= 0) return keys[i]; }
  return keys[keys.length - 1];
}

async function settleRound() {
  const resultItem = pickResult(round.bets);
  const side = ITEMS[resultItem].side;
  const totalBet = round.bets.reduce((s, b) => s + b.amount, 0);
  const poolWon = round.bets.some(b => b.item === side) ? Math.floor(db.pool) : 0;
  const sideStake = round.bets.filter(b => b.item === side).reduce((s, b) => s + b.amount, 0);
  let totalPayout = 0;
  const winners = [];
  for (const b of round.bets) {
    let win = 0;
    if (b.item === resultItem) win += b.amount * ITEMS[resultItem].multiplier;
    if (b.item === side) {
      win += b.amount * db.settings.sideMultiplier;
      if (sideStake > 0 && poolWon > 0) win += Math.floor(poolWon * (b.amount / sideStake));
    }
    b.win = win;
    if (!APP_API_URL) b.balanceAfter = demoUser(b.userId).balance; // demo me turant; real me credit ke baad set hota hai
    if (win > 0) {
      totalPayout += win;
      try { b.balanceAfter = await credit(b.userId, win, `bear-ferris:${round.id}:${b.id}`); }
      catch (e) { b.creditError = e.message; console.error('credit fail', b.userId, e.message); }
      winners.push({ userId: b.userId, name: b.name, item: b.item, amount: b.amount, win });
    }
  }
  if (poolWon > 0) db.pool = 0;
  round.result = {
    item: resultItem, label: ITEMS[resultItem].label, multiplier: ITEMS[resultItem].multiplier,
    side, totalBet, totalPayout, profit: totalBet - totalPayout, poolWon, winners,
  };
  // YOSHI User Game Record: har bet ka record bhejo / queue karo
  for (const b of round.bets) {
    const rec = gameRecord(round, b, resultItem);
    b.record = rec;
    try { const sent = await sendRecordToYoshi(rec); if (!sent) { /* local only */ } }
    catch (e) { db.pendingRecords.push(rec); console.error('YOSHI record queue', e.message); }
  }
  db.rounds.unshift({
    id: round.id, createdAt: round.createdAt, settledAt: now(),
    result: resultItem, side, totalBet, totalPayout, profit: totalBet - totalPayout, poolWon,
    bets: round.bets.map(b => ({ userId: b.userId, name: b.name, item: b.item, amount: b.amount, win: b.win || 0, record: b.record || null })),
  });
  db.rounds = db.rounds.slice(0, 500);
  save();
}

function startRound() {
  db.roundSeq += 1;
  round = {
    id: 'R' + db.roundSeq, phase: 'betting', createdAt: now(),
    endsAt: now() + db.settings.bettingSeconds * 1000, bets: [], result: null,
  };
  save();
  io.emit('state', publicState());
}
async function tick() {
  if (!round) { if (db.settings.gameOn) startRound(); return; }
  if (now() < round.endsAt) return;
  if (round.phase === 'betting') {
    round.phase = 'result';
    round.endsAt = now() + db.settings.resultSeconds * 1000;
    try { await settleRound(); } catch (e) { console.error('settle fail', e); }
    io.emit('result', { roundId: round.id, result: round.result });
    io.emit('state', publicState());
  } else {
    if (db.settings.gameOn) startRound();
    else { round = null; io.emit('state', publicState()); }
  }
}
setInterval(() => { tick().catch(e => console.error(e)); }, 500);
setInterval(() => io.emit('state', publicState()), 1000); // countdown sync

async function placeBet({ userId, name, item, amount }) {
  if (!db.settings.gameOn) throw new Error('Game is off');
  if (!round || round.phase !== 'betting') throw new Error('Betting closed, next round ka wait karo');
  if (!ITEMS[item] && !SIDES.includes(item)) throw new Error('Invalid item');
  amount = Math.floor(Number(amount));
  if (!amount || amount < db.settings.minBet) throw new Error('Minimum bet ' + db.settings.minBet);
  const already = round.bets.filter(b => b.userId === userId && b.item === item).reduce((s, b) => s + b.amount, 0);
  if (already + amount > db.settings.maxBetPerItem) throw new Error('Max bet per item ' + db.settings.maxBetPerItem);
  const balance = await debit(userId, name, amount, `bear-ferris:${round.id}:bet`);
  const bet = { id: uid(), userId, name: name || userId, item, amount, at: now(), win: 0 };
  round.bets.push(bet);
  db.pool += amount * (db.settings.poolPercent / 100);
  save();
  io.emit('betPlaced', { roundId: round.id, item, amount, totals: publicState().round.totals, pool: Math.floor(db.pool) });
  io.emit('state', publicState());
  return { bet, balance, roundId: round.id };
}

// ---------- express ----------
const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });
app.use(express.json({ limit: '100kb' }));
app.use((req, res, next) => { // CORS (app WebView ke liye)
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});
app.use(express.static(path.join(__dirname, 'public')));

app.get('/health', (req, res) => res.json({ ok: true, game: 'bear-ferris', demoMode: DEMO_MODE, realCoins: !!APP_API_URL, time: now() }));
app.get('/api/config', (req, res) => res.json({ ok: true, items: ITEMS, sides: SIDES, chips: db.settings.chips, minBet: db.settings.minBet, maxBetPerItem: db.settings.maxBetPerItem, bettingSeconds: db.settings.bettingSeconds }));
app.get('/api/state', (req, res) => res.json({ ok: true, ...publicState() }));
app.get('/api/balance', async (req, res) => {
  const auth = await verifyToken(req);
  if (!auth.ok) return res.status(401).json({ ok: false, error: auth.error });
  try { res.json({ ok: true, userId: auth.userId, balance: await getBalance(auth.userId, auth.name) }); }
  catch (e) { res.status(502).json({ ok: false, error: e.message }); }
});
app.post('/api/bet', async (req, res) => {
  const auth = await verifyToken(req);
  if (!auth.ok) return res.status(401).json({ ok: false, error: auth.error });
  try {
    const out = await placeBet({ userId: auth.userId, name: auth.name, item: String(req.body.item || ''), amount: req.body.amount });
    res.json({ ok: true, ...out });
  } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});
app.get('/api/history', (req, res) => {
  const userId = cleanId(req.query.userId);
  const rows = [];
  for (const r of db.rounds) for (const b of r.bets) if (!userId || b.userId === userId) rows.push({ roundId: r.id, settledAt: r.settledAt, result: r.result, ...b });
  res.json({ ok: true, history: rows.slice(0, 100) });
});
app.get('/api/rounds', (req, res) => res.json({ ok: true, rounds: db.rounds.slice(0, 50).map(({ bets, ...r }) => r) }));

app.get('/api/integration/records', (req, res) => {
  // YOSHI panel / developer yaha se User Game Record format me records le sakta hai (pull)
  const userId = cleanId(req.query.userId);
  const records = [];
  for (const r of db.rounds) for (const b of r.bets) if (b.record && (!userId || b.userId === userId)) records.push(b.record);
  res.json({ ok: true, game: 'bear_ferris_wheel', pendingToYoshi: db.pendingRecords.length, records: records.slice(0, 200) });
});

// ---------- admin ----------
const adminTokens = new Set();
function requireAdmin(req, res, next) {
  const t = (req.headers.authorization || '').replace(/^Bearer\s+/i, '') || req.query.adminToken || '';
  if (!adminTokens.has(t)) return res.status(401).json({ ok: false, error: 'Admin login required' });
  next();
}
app.post('/api/admin/login', (req, res) => {
  if (String(req.body.password || '') !== ADMIN_PASSWORD) return res.status(401).json({ ok: false, error: 'Wrong password' });
  const token = uid() + uid();
  adminTokens.add(token);
  res.json({ ok: true, token });
});
app.get('/api/admin/stats', requireAdmin, (req, res) => {
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const sum = rows => rows.reduce((a, r) => ({ bet: a.bet + r.totalBet, payout: a.payout + r.totalPayout, profit: a.profit + r.profit }), { bet: 0, payout: 0, profit: 0 });
  const all = sum(db.rounds);
  const todayRows = db.rounds.filter(r => r.settledAt >= today.getTime());
  res.json({
    ok: true, state: publicState(), settings: db.settings, pool: Math.floor(db.pool),
    totalRounds: db.rounds.length, allTime: all, today: sum(todayRows),
    actualRtp: all.bet ? Math.round((all.payout / all.bet) * 1000) / 10 : 0,
    users: Object.values(db.users).sort((a, b) => b.totalBet - a.totalBet).slice(0, 50),
    demoMode: DEMO_MODE, realCoins: !!APP_API_URL,
  });
});
app.post('/api/admin/settings', requireAdmin, (req, res) => {
  const s = db.settings, b = req.body || {};
  const num = (k, min, max) => { if (b[k] !== undefined) s[k] = Math.min(max, Math.max(min, Number(b[k]) || 0)); };
  if (b.gameOn !== undefined) s.gameOn = !!b.gameOn;
  num('bettingSeconds', 5, 300); num('resultSeconds', 2, 60);
  num('minBet', 1, 1e9); num('maxBetPerItem', 1, 1e12);
  num('targetRtp', 10, 120); num('profitControlStrength', 0, 100);
  num('sideMultiplier', 1, 100); num('poolPercent', 0, 50);
  num('maxPayoutPerRound', 0, 1e12); num('demoStartingCoins', 0, 1e12);
  if (Array.isArray(b.chips) && b.chips.length) s.chips = b.chips.map(Number).filter(x => x > 0).slice(0, 8);
  save();
  if (s.gameOn && !round) startRound();
  io.emit('state', publicState());
  res.json({ ok: true, settings: s });
});
app.get('/api/admin/rounds', requireAdmin, (req, res) => res.json({ ok: true, rounds: db.rounds.slice(0, 100) }));
app.post('/api/admin/pool/reset', requireAdmin, (req, res) => { db.pool = 0; save(); io.emit('state', publicState()); res.json({ ok: true, pool: 0 }); });

// ---------- socket ----------
io.on('connection', socket => {
  socket.emit('state', publicState());
  socket.on('bet', async (data, ack) => {
    try {
      const auth = await verifyToken({ headers: {}, body: data || {}, query: {} });
      if (!auth.ok) throw new Error(auth.error);
      const out = await placeBet({ userId: auth.userId, name: auth.name, item: String(data.item || ''), amount: data.amount });
      if (typeof ack === 'function') ack({ ok: true, ...out });
    } catch (e) { if (typeof ack === 'function') ack({ ok: false, error: e.message }); }
  });
});

if (db.settings.gameOn) startRound();
server.listen(PORT, () => console.log(`Bear Ferris server on http://localhost:${PORT}  admin: /admin  demo: /demo  demoMode=${DEMO_MODE} realCoins=${!!APP_API_URL}`));
