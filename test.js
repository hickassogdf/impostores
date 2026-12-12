// Simula 4 jogadores numa partida completa contra o servidor local
const { io } = require('socket.io-client');
const URL = process.env.URL || 'http://localhost:3000';
const names = ['Ana', 'Beto', 'Caio', 'Duda'];
const C = names.map((n, i) => ({ n, pid: 'p' + i, s: io(URL, { forceNew: true }), st: null }));
const wait = ms => new Promise(r => setTimeout(r, ms));
const until = async (f, t = 3000) => { const e = Date.now() + t; while (!f()) { if (Date.now() > e) throw new Error('timeout'); await wait(20); } };
(async () => {
  C.forEach(c => c.s.on('state', s => c.st = s));
  C[0].s.emit('create', { name: 'Ana', pid: 'p0' });
  await until(() => C[0].st);
  const code = C[0].st.code;
  for (const c of C.slice(1)) c.s.emit('join', { code, name: c.n, pid: c.pid });
  await until(() => C[0].st.players.length === 4);
  C[0].s.emit('settings', { rounds: 1, mode: 'parecido' });
  C[0].s.emit('start');
  await until(() => C.every(c => c.st.phase === 'card'));
  const imps = C.filter(c => c.st.card.imp);
  console.log('cartas:', C.map(c => `${c.n}=${c.st.card.name}${c.st.card.imp ? '(IMP)' : ''}`).join(', '));
  if (imps.length !== 1) throw new Error('deveria ter 1 impostor');
  if (C.some(c => c.st.game.secret)) throw new Error('segredo vazou');
  C[0].s.emit('ready');
  for (let q = 0; q < 4; q++) {
    await until(() => C[0].st.phase === 'ask');
    const asker = C.find(c => c.pid === C[0].st.game.asker);
    asker.s.emit('ask', 'Pergunta ' + q);
    await until(() => C.every(c => c.st.phase === 'answer'));
    C.forEach(c => c.s.emit('answer', c.n + ' resp ' + q));
    await until(() => C[0].st.phase === 'boards');
    C[0].s.emit('next');
  }
  await until(() => C.every(c => c.st.phase === 'vote'));
  const imp = imps[0];
  C.forEach(c => c.s.emit('vote', c === imp ? C.find(x => x !== imp).pid : imp.pid));
  await until(() => C.every(c => c.st.phase === 'guess'));
  if (C.some(c => c.st.game.secret)) throw new Error('segredo vazou antes do chute');
  imp.s.emit('guess', 'chute');
  await until(() => C[0].st.game.secret);
  C[0].s.emit('verdict', false);
  await until(() => C.every(c => c.st.phase === 'end'));
  console.log('placar:', C[0].st.players.map(p => `${p.name}:${p.score}`).join(' '), '| jogador era', C[0].st.game.secret.main);
  // reconexão
  C[1].s.disconnect(); await wait(100);
  const r = io(URL, { forceNew: true }); let rs = null; r.on('state', s => rs = s);
  r.emit('join', { code, name: '', pid: 'p1' }); await until(() => rs);
  console.log('reconectou:', rs.players.find(p => p.pid === 'p1').online, 'fase', rs.phase);
  console.log('OK');
  process.exit(0);
})().catch(e => { console.error('FALHOU', e); process.exit(1); });
