const express = require('express');
const http = require('http');
const path = require('path');
const { Server } = require('socket.io');
const PACKS = require('./presets');

const app = express();
const server = http.createServer(app);
const io = new Server(server);
const PORT = process.env.PORT || 3000;
const MAX = 6; // máximo de jogadores por sala

// HTML nunca vem do cache, assim todo mundo pega a versão nova depois de um deploy
app.use(express.static(path.join(__dirname, 'public'), {
  setHeaders: (res, file) => { if (file.endsWith('.html')) res.setHeader('Cache-Control', 'no-store'); },
}));
// fotos: public/fotos, a pasta "fotos" ao lado do projeto, ou FOTOS_DIR
const fs = require('fs');
for (const dir of [process.env.FOTOS_DIR, path.join(__dirname, '..', 'fotos')].filter(Boolean)) {
  if (fs.existsSync(dir)) { app.use('/fotos', express.static(dir)); console.log('Fotos em', dir); }
}
app.get('/health', (_, res) => res.send('ok'));
app.get('/packs', (_, res) => res.json(Object.fromEntries(Object.entries(PACKS).map(([k, p]) => [k, { name: p.name, count: p.pairs.length, kind: p.kind }]))));

const rooms = new Map(); // code -> room
const clean = (s, n) => String(s ?? '').trim().slice(0, n);
const shuffle = a => { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };

function newCode() {
  const L = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  let c; do { c = Array.from({ length: 4 }, () => L[Math.floor(Math.random() * L.length)]).join(''); } while (rooms.has(c));
  return c;
}

function makeRoom(hostPid) {
  return {
    code: newCode(), host: hostPid, players: [], // {pid,name,sid,online,score}
    settings: { packs: ['br', 'mundo', 'lendas', 'selecao', 'europa', 'sul', 'brRetro', 'br90', 'custom'], mode: 'parecido', knows: true, rounds: 1, noRepeat: true },
    custom: [], used: new Set(), phase: 'lobby', game: null, touched: Date.now(),
  };
}

const P = (room, pid) => room.players.find(p => p.pid === pid);
// só espera quem está na sala; quem caiu ou saiu não trava a partida
const allDone = (room, map) => room.players.filter(p => p.online).every(p => map[p.pid] != null);
// pula a vez de perguntar de quem não está mais na sala
function skipAbsentAsker(room) {
  const g = room.game;
  while (room.phase === 'ask' && !P(room, g.order[g.ask])?.online) {
    if (g.ask >= g.order.length - 1) { if (g.round >= g.rounds) { startVote(room); return; } g.round++; g.ask = 0; } else g.ask++;
  }
}
const addScore = (room, pid, n) => { const p = P(room, pid); if (p) p.score += n; };
const online = room => room.players.filter(p => p.online);

function cardFor(room, pid) {
  const g = room.game; if (!g) return null;
  const [main, sim, hint, pos] = g.pair;
  const kind = g.kind;
  if (pid !== g.imp) return { imp: false, name: main, pos, kind };
  if (!g.knows) return { imp: false, name: sim, pos, kind };
  return { imp: true, name: g.mode === 'dica' ? hint : sim, pos: g.mode === 'dica' ? null : pos, mode: g.mode, kind };
}

function view(room, pid) {
  const g = room.game;
  const base = {
    code: room.code, host: room.host, me: pid, phase: room.phase, settings: room.settings,
    custom: room.custom,
    stats: ['lobby', 'end'].includes(room.phase) ? poolStats(room) : null, reset: !!room.lastReset,
    players: room.players.map(p => ({ pid: p.pid, name: p.name, online: p.online, score: p.score, bot: !!p.bot })),
  };
  if (!g) return base;
  const reveal = room.phase === 'end' || (room.phase === 'guess' && !!g.guess?.text);
  return {
    ...base,
    card: cardFor(room, pid),
    game: {
      round: g.round, rounds: g.rounds, ask: g.ask, order: g.order,
      asker: g.order[g.ask], question: g.question,
      answered: Object.keys(g.answers), myAnswer: g.answers[pid] ?? null,
      voted: Object.keys(g.votes), myVote: g.votes[pid] ?? null,
      hist: g.hist,
      result: g.result,
      guess: g.guess,
      secret: reveal ? { main: g.pair[0], got: g.mode === 'dica' ? g.pair[2] : g.pair[1], pos: g.pair[3], imp: g.imp, mode: g.mode, kind: g.kind } : null,
    },
  };
}

function broadcast(room) {
  room.touched = Date.now();
  const g = room.game;
  if (g && room.players.some(p => p.online)) {
    if (room.phase === 'ask') skipAbsentAsker(room);
    if (room.phase === 'answer' && allDone(room, g.answers)) finishAnswers(room);
    if (room.phase === 'vote' && allDone(room, g.votes)) finishVote(room);
  }
  for (const p of room.players) if (p.online && p.sid) io.to(p.sid).emit('state', view(room, p.pid));
  botTick(room);
}

/* ---------- bots ---------- */
const pick = a => a[Math.floor(Math.random() * a.length)];
const BOT_QT = ['Uma palavra pra definir esse time', 'Qual o maior rival?', 'Qual a cor que vem na cabeça?', 'Qual título você lembra?', 'Um craque histórico dele', 'Como é a torcida?', 'Nota de 0 a 10 pra camisa'];
const BOT_Q = ['Em qual clube você pensa?', 'Qual a principal característica dele?', 'Uma palavra pra definir ele', 'Ele é mais técnico ou mais físico?', 'Em que década ele brilhou?', 'Qual título você lembra dele?', 'Ele joga ou jogou na Europa?', 'Como é o jeito dele comemorar?', 'Nota de 0 a 10 pra ele', 'Com que outro jogador você compara?'];
const BOT_A = {
  ATA: ['Faz muito gol', 'Atacante', 'Rápido demais', 'Finalização', 'Camisa 9', 'Artilheiro', 'Decisivo'],
  MEI: ['Meio-campo', 'Passe', 'Camisa 10', 'Visão de jogo', 'Assistência', 'Craque'],
  GOL: ['Goleiro', 'Defesa', 'Pega pênalti', 'Luvas', 'Paredão'],
  ZAG: ['Zagueiro', 'Alto', 'Cabeceio', 'Xerife'],
  VOL: ['Volante', 'Marcação', 'Desarme', 'Raçudo'],
  LAT: ['Lateral', 'Cruzamento', 'Apoia o ataque', 'Fôlego'],
  T: ['Torcida enorme', 'Estádio lotado', 'Muitos títulos', 'Camisa tradicional', 'Rival histórico', 'Tradição', 'Gigante', 'Já foi campeão'],
  X: ['Craque', 'Seleção', 'Ídolo', 'Já foi campeão', 'Habilidoso', 'Experiente', '8', '9', 'Top'],
};
function botAnswer(room, pid) {
  const g = room.game, c = cardFor(room, pid);
  const opts = c.kind === 'time' ? BOT_A.T : [...(BOT_A[c.pos] || []), ...BOT_A.X];
  if (pid !== g.imp && g.pair[2] && Math.random() < 0.25) return g.pair[2].split(' ').slice(0, 3).join(' ');
  if (c.imp && g.mode === 'dica' && Math.random() < 0.4) return c.name.split(' ').slice(0, 2).join(' ');
  return pick(opts);
}
function later(room, key, fn) {
  room.botJobs = room.botJobs || new Set();
  if (room.botJobs.has(key)) return;
  room.botJobs.add(key);
  setTimeout(() => { room.botJobs.delete(key); try { if (rooms.get(room.code) === room) fn(); } catch (e) { console.error('Erro no bot', e); } }, 900 + Math.random() * 1800);
}
function botTick(room) {
  const g = room.game; if (!g) return;
  const bots = room.players.filter(p => p.bot);
  if (!bots.length) return;
  const step = `${room.phase}.${g.round}.${g.ask}`;
  const asker = g.order[g.ask], askIdx = g.ask, rnd = g.round;
  if (room.phase === 'ask' && P(room, asker)?.bot)
    later(room, 'ask' + step, () => { if (room.phase !== 'ask' || g.ask !== askIdx || g.round !== rnd) return; g.question = pick(g.kind === 'time' ? BOT_QT : BOT_Q); g.answers = {}; room.phase = 'answer'; broadcast(room); });
  if (room.phase === 'answer') for (const b of bots) if (g.answers[b.pid] == null)
    later(room, 'ans' + step + b.pid, () => { if (room.phase !== 'answer' || g.answers[b.pid] != null) return; g.answers[b.pid] = botAnswer(room, b.pid); if (allDone(room, g.answers)) finishAnswers(room); broadcast(room); });
  if (room.phase === 'vote') for (const b of bots) if (g.votes[b.pid] == null)
    later(room, 'vote' + step + b.pid, () => {
      if (room.phase !== 'vote' || g.votes[b.pid] != null) return;
      const others = room.players.filter(p => p.pid !== b.pid);
      // bot inocente acerta o impostor 40% das vezes, senão vota em alguém aleatório
      g.votes[b.pid] = b.pid !== g.imp && Math.random() < 0.4 ? g.imp : pick(others).pid;
      if (allDone(room, g.votes)) finishVote(room);
      broadcast(room);
    });
  if (room.phase === 'guess' && P(room, g.imp)?.bot && !g.guess.text)
    later(room, 'guess' + step, () => { if (room.phase !== 'guess' || g.guess.text) return; g.guess.text = Math.random() < 0.4 ? g.pair[0] : (g.mode === 'dica' ? pick(['Neymar', 'Messi', 'Pelé', 'Zico']) : g.pair[1]); broadcast(room); });
}

function roomSeen(room) {
  const all = new Set();
  for (const pl of room.players) if (pl.online && pl.seen) for (const n of pl.seen) all.add(n);
  return all;
}
function poolStats(room) {
  const p = pool(room), seen = roomSeen(room);
  return { total: p.length, seen: p.filter(x => seen.has(x[0]) || room.used.has(x[0])).length };
}
function pool(room) {
  let p = [];
  for (const k of room.settings.packs) {
    const kind = k === 'custom' ? 'jogador' : PACKS[k]?.kind || 'jogador';
    p = p.concat((k === 'custom' ? room.custom : (PACKS[k]?.pairs || [])).map(x => Object.assign([...x], { kind })));
  }
  return p;
}

function startGame(room) {
  if (room.players.length < 3) return 'Precisa de pelo menos 3 jogadores.';
  let mode = room.settings.mode === 'misto' ? (Math.random() < 0.5 ? 'parecido' : 'dica') : room.settings.mode;
  let p = pool(room);
  if (!p.length) return 'Escolha pelo menos um preset.';
  const ok = x => (mode === 'parecido' ? x[1] : x[2]);
  if (!p.some(ok)) mode = mode === 'parecido' ? 'dica' : 'parecido';
  p = p.filter(x => (mode === 'parecido' ? x[1] : x[2]));
  const seen = roomSeen(room);
  let fresh = p.filter(x => !room.used.has(x[0]) && !(room.settings.noRepeat && seen.has(x[0])));
  room.lastReset = false;
  if (!fresh.length) { room.used.clear(); fresh = p.filter(x => !room.used.has(x[0])); room.lastReset = true; }
  if (!fresh.length) fresh = p;
  const pair = fresh[Math.floor(Math.random() * fresh.length)];
  room.used.add(pair[0]);
  const pids = room.players.map(x => x.pid);
  room.game = {
    pair, kind: pair.kind || 'jogador', mode, knows: mode === 'dica' || room.settings.knows,
    imp: pids[Math.floor(Math.random() * pids.length)],
    order: shuffle(pids), round: 1, rounds: room.settings.rounds, ask: 0,
    question: '', answers: {}, votes: {}, hist: [], result: null, guess: null,
  };
  room.phase = 'card';
  return null;
}

function finishAnswers(room) {
  const g = room.game;
  g.hist.push({ round: g.round, asker: g.order[g.ask], q: g.question, ans: { ...g.answers } });
  room.phase = 'boards';
}

function nextQuestion(room) {
  const g = room.game;
  if (g.ask >= g.order.length - 1) {
    if (g.round >= g.rounds) return startVote(room);
    g.round++; g.ask = 0;
  } else g.ask++;
  g.question = ''; g.answers = {};
  room.phase = 'ask';
}

function endGuess(room, hit) {
  const g = room.game; g.guess.verdict = hit ? 'hit' : 'miss';
  if (hit) { addScore(room, g.imp, 1); g.result.msg = 'guessed'; }
  else { room.players.forEach(p => { if (p.pid !== g.imp) p.score += 1; }); g.result.msg = 'caught'; }
  room.phase = 'end';
}

function startVote(room) { room.game.votes = {}; room.phase = 'vote'; }

function finishVote(room) {
  const g = room.game, tally = {};
  for (const v of Object.values(g.votes)) tally[v] = (tally[v] || 0) + 1;
  const ent = Object.entries(tally).sort((a, b) => b[1] - a[1]);
  const top = ent.length && (ent.length === 1 || ent[0][1] > ent[1][1]) ? ent[0][0] : null;
  const caught = top === g.imp;
  g.result = { tally, top, caught };
  if (caught) {
    room.phase = 'guess'; g.guess = { text: null, verdict: null };
    // se o impostor não chutar em 90 s, a maioria vence
    const ref = g; setTimeout(() => { try { if (room.game === ref && room.phase === 'guess' && !ref.guess.text) { endGuess(room, false); broadcast(room); } } catch (e) { console.error(e); } }, 90e3);
  }
  else { addScore(room, g.imp, 2); g.result.msg = 'escaped'; room.phase = 'end'; }
}

io.on('connection', socket => {
  // nenhum erro num evento pode derrubar o servidor inteiro
  const rawOn = socket.on.bind(socket);
  socket.on = (ev, fn) => rawOn(ev, (...a) => { try { fn(...a); } catch (e) { console.error('Erro no evento', ev, e); } });
  let room = null, pid = null;
  const err = m => socket.emit('err', m);
  const isHost = () => room && room.host === pid;
  // se o dono saiu, qualquer um pode comandar o fim de jogo
  const canLead = () => room && (isHost() || !P(room, room.host)?.online);

  socket.on('create', ({ name, pid: id }) => {
    pid = clean(id, 40); name = clean(name, 20);
    if (!pid || !name) return err('Digite seu nome.');
    room = makeRoom(pid); rooms.set(room.code, room);
    room.players.push({ pid, name, sid: socket.id, online: true, score: 0 });
    broadcast(room);
  });

  socket.on('join', ({ code, name, pid: id }) => {
    code = clean(code, 4).toUpperCase(); pid = clean(id, 40); name = clean(name, 20);
    const r = rooms.get(code);
    if (!r) return err('Sala não encontrada.');
    const existing = P(r, pid);
    if (existing) { existing.sid = socket.id; existing.online = true; if (name) existing.name = name; }
    else {
      if (!name) return err('Digite seu nome.');
      if (r.phase !== 'lobby' && r.phase !== 'end') return err('A partida já começou. Espere acabar.');
      if (r.players.length >= MAX) return err('Sala cheia (máximo de 6 jogadores).');
      if (r.players.some(p => p.name.toLowerCase() === name.toLowerCase())) return err('Já tem alguém com esse nome.');
      r.players.push({ pid, name, sid: socket.id, online: true, score: 0 });
    }
    room = r;
    if (!P(room, room.host)?.online) room.host = pid;
    broadcast(room);
  });

  socket.on('seen', list => {
    const me = room && P(room, pid); if (!me || !Array.isArray(list)) return;
    me.seen = new Set(list.slice(-3000).map(x => clean(x, 40)).filter(Boolean));
    broadcast(room);
  });
  socket.on('settings', s => {
    if (!isHost() || room.phase !== 'lobby' && room.phase !== 'end') return;
    const st = room.settings;
    if (Array.isArray(s.packs)) st.packs = s.packs.filter(k => PACKS[k] || k === 'custom');
    if (['parecido', 'dica', 'misto'].includes(s.mode)) st.mode = s.mode;
    if (typeof s.knows === 'boolean') st.knows = s.knows;
    if ([1, 2, 3].includes(s.rounds)) st.rounds = s.rounds;
    if (typeof s.noRepeat === 'boolean') st.noRepeat = s.noRepeat;
    broadcast(room);
  });

  socket.on('addCustom', ({ main, sim, hint }) => {
    if (!isHost()) return;
    main = clean(main, 40); sim = clean(sim, 40); hint = clean(hint, 60);
    if (!main || (!sim && !hint) || room.custom.length >= 100) return;
    room.custom.push([main, sim, hint, null]); broadcast(room);
  });
  socket.on('addBot', () => {
    if (!isHost() || room.phase !== 'lobby' || room.players.length >= MAX) return;
    let n = 1; while (room.players.some(p => p.name === 'Bot ' + n)) n++;
    room.players.push({ pid: 'bot-' + Math.random().toString(36).slice(2), name: 'Bot ' + n, sid: null, online: true, score: 0, bot: true });
    broadcast(room);
  });
  socket.on('delCustom', i => { if (isHost()) { room.custom.splice(i, 1); broadcast(room); } });
  socket.on('kick', target => {
    if (!isHost() || room.phase !== 'lobby' || target === pid) return;
    const t = P(room, target); if (!t) return;
    room.players = room.players.filter(p => p.pid !== target);
    if (t.sid) io.to(t.sid).emit('kicked');
    broadcast(room);
  });

  socket.on('start', () => {
    if (!canLead() || !['lobby', 'end'].includes(room.phase)) return;
    if (!isHost()) room.host = pid;
    room.players = room.players.filter(p => p.online); // quem saiu fica de fora da próxima
    const e = startGame(room); if (e) return err(e);
    broadcast(room);
  });

  socket.on('ready', () => { // host leaves the card screen once everyone saw it
    if (!isHost() || room.phase !== 'card') return;
    room.phase = 'ask'; broadcast(room);
  });

  socket.on('ask', q => {
    if (!room || room.phase !== 'ask') return;
    const g = room.game;
    if (g.order[g.ask] !== pid && !isHost()) return;
    g.question = clean(q, 120); g.answers = {}; room.phase = 'answer'; broadcast(room);
  });

  socket.on('answer', a => {
    if (!room || room.phase !== 'answer' || !P(room, pid)) return;
    const g = room.game;
    g.answers[pid] = clean(a, 80) || '…';
    if (allDone(room, g.answers)) finishAnswers(room);
    broadcast(room);
  });

  socket.on('skip', () => { // host: stop waiting for missing answers/votes
    if (!isHost()) return;
    if (room.phase === 'answer') { room.players.forEach(p => { if (room.game.answers[p.pid] == null) room.game.answers[p.pid] = '(não respondeu)'; }); finishAnswers(room); }
    else if (room.phase === 'vote') finishVote(room);
    else if (room.phase === 'guess' && !room.game.guess.text) endGuess(room, false);
    broadcast(room);
  });

  socket.on('next', () => { if (isHost() && room.phase === 'boards') { nextQuestion(room); broadcast(room); } });
  socket.on('voteNow', () => { if (isHost() && ['ask', 'boards'].includes(room.phase)) { startVote(room); broadcast(room); } });

  socket.on('vote', target => {
    if (!room || room.phase !== 'vote' || target === pid || !P(room, target) || !P(room, pid)) return;
    const g = room.game; g.votes[pid] = target;
    if (allDone(room, g.votes)) finishVote(room);
    broadcast(room);
  });

  socket.on('guess', t => {
    if (!room || room.phase !== 'guess' || room.game.imp !== pid || room.game.guess.text) return;
    room.game.guess.text = clean(t, 60) || '…'; broadcast(room);
  });

  socket.on('verdict', hit => {
    if (!isHost() || room.phase !== 'guess' || !room.game.guess.text || room.game.guess.verdict) return;
    endGuess(room, !!hit); broadcast(room);
  });

  socket.on('lobby', () => { if (canLead() && room.phase === 'end') { if (!isHost()) room.host = pid; room.players = room.players.filter(p => p.online); }
    if (isHost() && room.phase === 'end') { room.phase = 'lobby'; room.game = null; broadcast(room); } });

  socket.on('leave', () => {
    if (!room) return;
    const me = P(room, pid);
    if (['lobby', 'end'].includes(room.phase)) room.players = room.players.filter(p => p.pid !== pid);
    else if (me) { me.online = false; me.sid = null; } // no meio da partida fica como ausente
    const humans = room.players.filter(p => !p.bot && p.online);
    if (room.host === pid && humans[0]) room.host = humans[0].pid;
    if (!humans.length && !room.players.some(p => !p.bot && p.online)) rooms.delete(room.code); else broadcast(room);
    room = null;
  });

  socket.on('disconnect', () => {
    if (!room) return;
    const me = P(room, pid); if (!me || me.sid !== socket.id) return;
    me.online = false;
    if (room.phase === 'lobby') room.players = room.players.filter(p => p.pid !== pid);
    if (room.host === pid) { const n = online(room).filter(p => !p.bot)[0]; if (n) room.host = n.pid; }
    if (!room.players.some(p => !p.bot)) rooms.delete(room.code); else broadcast(room);
  });
});

// limpa salas paradas há mais de 2 horas
setInterval(() => { const t = Date.now() - 2 * 3600e3; for (const [c, r] of rooms) if (r.touched < t) rooms.delete(c); }, 10 * 60e3);

process.on('uncaughtException', e => console.error('Erro não tratado (servidor continua no ar):', e));
process.on('unhandledRejection', e => console.error('Promise rejeitada:', e));

server.listen(PORT, () => console.log(`Impostor do futebol rodando em http://localhost:${PORT}`));
