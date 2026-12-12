// Board UI for the browser build. All chess rules and the search live in the C# engine, which runs as
// WebAssembly inside engine-worker.js; this file only draws the state it reports and sends moves back.

const $ = (id) => document.getElementById(id);
const LEVELS = {
  easy: { ms: 250, depth: 2 },
  medium: { ms: 1000, depth: 6 },
  hard: { ms: 3000, depth: 14 },
};
const MIN_REPLY_MS = 450; // an instant reply feels like a glitch, so easy mode waits a beat
const PROMO_ORDER = [4, 3, 2, 1]; // queen, rook, bishop, knight (engine piece numbers)
const PIECE_NAMES = { P: 'pawn', N: 'knight', B: 'bishop', R: 'rook', Q: 'queen', K: 'king' };
const PIECE_VALUE = { P: 1, N: 3, B: 3, R: 5, Q: 9 };
const PIECES_AT_START = { P: 8, N: 2, B: 2, R: 2, Q: 1 };
const LEVEL_NOTES = {
  easy: 'Looks only 2 half-moves ahead, so it misses simple tactics.',
  medium: 'Thinks for up to a second, at most 6 half-moves ahead.',
  hard: 'Thinks for up to 3 seconds, at most 14 half-moves ahead.',
};

let state = null;        // last state reported by the engine
let human = 'w';
let flipped = false;
let level = localStorage.getItem('chess_level') in LEVELS ? localStorage.getItem('chess_level') : 'medium';
let busy = true;         // engine is loading or thinking
let selected = -1;
let gameId = 0;          // bumps on every new game so a late engine reply can be ignored
let drag = null;
let overClosed = false;  // the player dismissed the game-over card to look at the board
let started = false;     // false until the visitor picks a side on the start card
const clock = { w: 0, b: 0 }; // milliseconds each side has spent on its moves
let ticking = null;      // { side, since } while a clock is running

// ---------------------------------------------------------------- engine worker

const worker = new Worker('engine-worker.js', { type: 'module' });
const pending = new Map();
let seq = 0;

worker.onmessage = (e) => {
  const m = e.data;
  if (m.ready) return onReady();
  if (m.fatal) return fail(m.fatal);
  const p = pending.get(m.id);
  if (!p) return;
  pending.delete(m.id);
  if (m.error) p.reject(new Error(m.error)); else p.resolve(m.result);
};
worker.onerror = (e) => fail(e.message || 'The engine could not be loaded.');

function call(cmd, ...args) {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    worker.postMessage({ id, cmd, args });
  });
}

function fail(detail) {
  console.error(detail);
  $('veil').classList.remove('hidden');
  $('veil').classList.add('err');
  $('veil-text').textContent = "The engine couldn't start in this browser. It needs WebAssembly; try a current version of Chrome, Firefox, Safari or Edge.";
  $('status').textContent = '';
}

async function onReady() {
  $('veil').classList.add('hidden');
  for (const id of ['new-white', 'new-black', 'flip']) $(id).disabled = false;
  state = await call('NewGame', ''); // set the pieces up, then wait for the visitor to pick a side
  busy = false;
  render();
  $('start').classList.remove('hidden');
  $('start-white').focus({ preventScroll: true });
}

// ---------------------------------------------------------------- board

const boardEl = $('board');
const squares = []; // button per board square, indexed by engine square (a1 = 0, h8 = 63)

function buildBoard() {
  boardEl.textContent = '';
  for (let i = 0; i < 64; i++) {
    const row = Math.floor(i / 8), col = i % 8;
    const sq = flipped ? row * 8 + (7 - col) : (7 - row) * 8 + col;
    const el = document.createElement('button');
    el.type = 'button';
    el.className = 'sq' + ((sq % 8 + Math.floor(sq / 8)) % 2 === 0 ? ' d' : '');
    el.dataset.sq = sq;
    el.tabIndex = i === 0 ? 0 : -1;
    if (row === 7) el.insertAdjacentHTML('beforeend', `<span class="co f">${'abcdefgh'[sq % 8]}</span>`);
    if (col === 0) el.insertAdjacentHTML('beforeend', `<span class="co r">${Math.floor(sq / 8) + 1}</span>`);
    boardEl.appendChild(el);
    squares[sq] = el;
  }
}

const sqName = (sq) => 'abcdefgh'[sq % 8] + (Math.floor(sq / 8) + 1);
const isOwn = (ch) => ch !== '.' && (ch === ch.toUpperCase()) === (human === 'w');
const canMove = () => started && state && !busy && state.status === 'playing' && state.turn === human;
const targetsOf = (from) => (state ? state.moves.filter((m) => m[0] === from) : []);

function render({ slide = false } = {}) {
  if (!state) return;
  const targets = selected >= 0 ? targetsOf(selected).map((m) => m[1]) : [];

  for (let sq = 0; sq < 64; sq++) {
    const el = squares[sq], ch = state.board[sq];
    let img = el.querySelector('img');
    if (ch === '.') {
      if (img) img.remove();
    } else {
      const src = `pieces/${ch === ch.toUpperCase() ? 'w' : 'b'}${ch.toUpperCase()}.png`;
      if (!img) { img = document.createElement('img'); img.alt = ''; img.draggable = false; el.appendChild(img); }
      if (img.getAttribute('src') !== src) img.setAttribute('src', src);
      img.className = ''; img.style.transform = '';
    }
    el.classList.toggle('last', !!state.last && state.last.includes(sq));
    el.classList.toggle('sel', sq === selected);
    el.classList.toggle('tgt', targets.includes(sq));
    el.classList.toggle('cap', targets.includes(sq) && (ch !== '.' || (state.board[selected].toUpperCase() === 'P' && sq % 8 !== selected % 8)));
    el.classList.toggle('chk', state.check && sq === state.king);
    el.classList.toggle('own', canMove() && isOwn(ch));
    el.setAttribute('aria-label', sqName(sq) + (ch === '.' ? ', empty' : `, ${ch === ch.toUpperCase() ? 'white' : 'black'} ${PIECE_NAMES[ch.toUpperCase()]}`));
  }

  if (slide && state.last) slidePiece(state.last[0], state.last[1]);
  renderStatus();
  syncClock();
  renderPlayers();
  renderMoves();
  renderSearch();
  const humanMoves = human === 'w' ? Math.ceil(state.ply / 2) : Math.floor(state.ply / 2);
  $('undo').disabled = busy || humanMoves === 0;
}

function slidePiece(from, to) {
  const img = squares[to].querySelector('img');
  if (!img || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const a = squares[from].getBoundingClientRect(), b = squares[to].getBoundingClientRect();
  img.style.transform = `translate(${a.left - b.left}px, ${a.top - b.top}px)`;
  img.getBoundingClientRect(); // commit the start position before animating to the end
  img.classList.add('slide');
  img.style.transform = '';
}

function renderStatus(override) {
  const el = $('status');
  el.className = 'status';
  if (override) { el.textContent = override; el.classList.add('think'); return; }
  if (!started) { el.textContent = 'Pick a side to start.'; return; }
  const s = state.status, over = $('over');
  if (s === 'playing') {
    if (state.turn === human) el.textContent = state.check ? "Your move. You're in check." : state.ply === 0 ? 'Game started. Your move as White.' : 'Your move.';
    else { el.textContent = 'The engine is thinking…'; el.classList.add('think'); }
    overClosed = false;
    over.classList.add('hidden');
    return;
  }
  const won = s === 'checkmate' && state.winner === human;
  if (s === 'checkmate') {
    el.textContent = won ? 'Checkmate. You win!' : 'Checkmate. The engine wins.';
    el.classList.add(won ? 'win' : 'lose');
  } else {
    el.textContent = {
      stalemate: 'Draw by stalemate.',
      fifty: 'Draw by the 50-move rule.',
      threefold: 'Draw: the same position came up three times.',
      material: 'Draw: not enough pieces left to checkmate.',
    }[s] || 'Game over.';
  }
  if (overClosed || !over.classList.contains('hidden')) return;
  $('over-title').textContent = el.textContent;
  over.classList.toggle('win', won);
  over.classList.remove('hidden');
  $('over-again').focus({ preventScroll: true });
}

// Each side's clock counts up while it is that side's move, like a stopwatch per player.
const fmtClock = (ms) => { const t = Math.floor(ms / 100), s = Math.floor(t / 10); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}.${t % 10}`; };
function stopClock() {
  if (ticking) { clock[ticking.side] += performance.now() - ticking.since; ticking = null; }
}
function syncClock() {
  const side = started && state.status === 'playing' ? state.turn : null;
  if (!(ticking && ticking.side === side)) {
    stopClock();
    if (side) ticking = { side, since: performance.now() };
  }
  renderClocks();
}
function renderClocks() {
  for (const [id, color] of [['who-top', flipped ? 'w' : 'b'], ['who-bottom', flipped ? 'b' : 'w']]) {
    const el = $(id).querySelector('.clock'), live = !!ticking && ticking.side === color;
    el.textContent = fmtClock(clock[color] + (live ? performance.now() - ticking.since : 0));
    el.classList.toggle('on', live);
  }
}
setInterval(renderClocks, 100);

// The strips above and below the board: who sits there, what they have captured, and who is ahead on material.
function renderPlayers() {
  const count = {};
  for (const ch of state.board) if (ch !== '.') count[ch] = (count[ch] || 0) + 1;
  let lead = 0; // White's material minus Black's, in pawns
  for (const k in PIECE_VALUE) lead += PIECE_VALUE[k] * ((count[k] || 0) - (count[k.toLowerCase()] || 0));
  const thinking = busy && state.status === 'playing' && state.turn !== human;

  for (const [id, color] of [['who-top', flipped ? 'w' : 'b'], ['who-bottom', flipped ? 'b' : 'w']]) {
    const el = $(id), mine = color === human, other = color === 'w' ? 'b' : 'w';
    let caps = '';
    for (const k of 'QRBNP') {
      const taken = Math.max(0, PIECES_AT_START[k] - (count[other === 'w' ? k : k.toLowerCase()] || 0));
      if (taken) caps += `<span class="grp ${other}">${`<img alt="" src="pieces/${other}${k}.png">`.repeat(taken)}</span>`;
    }
    const ahead = color === 'w' ? lead : -lead;
    const html = [color, mine ? 'You' : 'Engine', caps, ahead > 0 ? `+${ahead}` : '', !mine && thinking ? 'thinking' : ''].join('|');
    if (el.dataset.shown === html) continue; // unchanged: leave the images alone
    el.dataset.shown = html;
    el.querySelector('.disc').className = `disc ${color}`;
    el.querySelector('.nm').textContent = mine ? 'You' : 'Engine';
    el.querySelector('.caps').innerHTML = caps;
    el.querySelector('.lead').textContent = ahead > 0 ? `+${ahead}` : '';
    el.querySelector('.aside').innerHTML = !mine && thinking ? 'thinking <span class="dots" aria-hidden="true"><i></i><i></i><i></i></span>' : '';
  }
}

function renderMoves() {
  const el = $('moves');
  if (!state.san.length) { el.innerHTML = '<li class="empty">No moves yet.</li>'; return; }
  let html = '';
  for (let i = 0; i < state.san.length; i += 2) {
    const cur = (j) => (j === state.san.length - 1 ? ' class="cur"' : '');
    html += `<li class="n">${i / 2 + 1}.</li><li${cur(i)}>${state.san[i]}</li><li${cur(i + 1)}>${state.san[i + 1] || ''}</li>`;
  }
  el.innerHTML = html;
  el.scrollTop = el.scrollHeight;
}

const compact = (n) => (n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e4 ? Math.round(n / 1e3) + 'k' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'k' : String(n));

function renderSearch() {
  const s = state.search;
  if (!s) return;
  const mine = human === 'w' ? -s.score : s.score; // from the engine's side
  let view;
  if (s.mate) view = mine > 0 ? 'It sees a forced checkmate.' : 'It sees that you have a forced checkmate.';
  else if (Math.abs(mine) < 15) view = 'It thinks the position is about even.';
  else view = `It thinks ${mine > 0 ? 'it is' : 'you are'} ahead by about ${(Math.abs(mine) / 100).toFixed(1)} pawn${Math.abs(mine) === 100 ? '' : 's'}.`;
  $('saw').innerHTML = `It played <b>${s.move}</b>. ${view}`;
  const speed = s.ms > 0 ? ` That is ${compact(Math.round((s.nodes / s.ms) * 1000))} a second.` : '';
  $('readout').textContent = `It looked ${s.depth} half-move${s.depth === 1 ? '' : 's'} ahead and checked ${compact(s.nodes)} positions in ${(s.ms / 1000).toFixed(2)} s.${speed}`;
}

// ---------------------------------------------------------------- playing

async function newGame(color) {
  const mine = ++gameId;
  human = color;
  flipped = color === 'b';
  selected = -1; closePromo();
  overClosed = false; $('over').classList.add('hidden'); $('start').classList.add('hidden');
  started = true;
  ticking = null; clock.w = 0; clock.b = 0;
  busy = true;
  buildBoard();
  if (state) { renderStatus('Starting a new game…'); }
  const s = await call('NewGame', '');
  if (mine !== gameId) return;
  state = s; busy = false;
  $('saw').textContent = 'After its first move, the engine says here what it thinks of the position.';
  $('readout').textContent = '';
  render();
  if (!matchMedia('(prefers-reduced-motion: reduce)').matches) { // deal the pieces in, so a new game is plain to see
    boardEl.classList.add('fresh');
    setTimeout(() => { if (mine === gameId) boardEl.classList.remove('fresh'); }, 430);
  }
  engineTurn();
}

async function engineTurn() {
  if (!state || state.status !== 'playing' || state.turn === human) return;
  const mine = gameId, began = performance.now();
  busy = true; render();
  let s;
  try { s = await call('Think', LEVELS[level].ms, LEVELS[level].depth); }
  catch (err) { if (mine === gameId) fail(err.message); return; }
  const wait = MIN_REPLY_MS - (performance.now() - began);
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  if (mine !== gameId) return;
  state = s; busy = false;
  if (ticking && ticking.side !== human) { // charge the engine its real search time, not the pause added so replies don't look instant
    clock[ticking.side] += s.search ? s.search.ms : performance.now() - ticking.since;
    ticking = null;
  }
  render({ slide: true });
}

async function play(from, to, promo, { slide = true } = {}) {
  const mine = gameId;
  busy = true; selected = -1; closePromo();
  const s = await call('Play', from, to, promo);
  if (mine !== gameId) return;
  busy = false;
  if (s.error) { render(); return; }
  state = s;
  render({ slide });
  engineTurn();
}

function tryMove(from, to, opts) {
  const options = targetsOf(from).filter((m) => m[1] === to);
  if (!options.length) return false;
  if (options[0][2] !== -1) openPromo(from, to, opts); else play(from, to, -1, opts);
  return true;
}

function tap(sq) {
  if (!canMove()) return;
  if (selected >= 0 && tryMove(selected, sq)) return;
  selected = isOwn(state.board[sq]) && sq !== selected ? sq : -1;
  render();
}

// ---------------------------------------------------------------- promotion

function openPromo(from, to, opts) {
  const el = $('promo');
  const rect = squares[to].getBoundingClientRect(), wrap = boardEl.getBoundingClientRect();
  const atTop = rect.top - wrap.top < wrap.height / 2;
  el.style.left = `${((rect.left - wrap.left) / wrap.width) * 100}%`;
  el.style.top = atTop ? '0' : 'auto';
  el.style.bottom = atTop ? 'auto' : '0';
  el.textContent = '';
  for (const p of atTop ? PROMO_ORDER : [...PROMO_ORDER].reverse()) {
    const b = document.createElement('button');
    b.type = 'button';
    const letter = 'PNBRQ'[p];
    b.setAttribute('aria-label', `Promote to ${PIECE_NAMES[letter]}`);
    b.innerHTML = `<img alt="" src="pieces/${human}${letter}.png">`;
    b.onclick = () => play(from, to, p, opts);
    el.appendChild(b);
  }
  el.classList.remove('hidden');
  el.querySelector(atTop ? 'button' : 'button:last-child').focus();
}
function closePromo() { $('promo').classList.add('hidden'); }

// ---------------------------------------------------------------- pointer and keyboard input

const sqFromPoint = (x, y) => {
  const el = document.elementFromPoint(x, y);
  const cell = el && el.closest ? el.closest('.sq') : null;
  return cell && boardEl.contains(cell) ? Number(cell.dataset.sq) : -1;
};

boardEl.addEventListener('pointerdown', (e) => {
  if (e.button !== undefined && e.button !== 0) return;
  closePromo();
  const sq = sqFromPoint(e.clientX, e.clientY);
  if (sq < 0 || !canMove()) return;
  e.preventDefault();

  if (selected >= 0 && sq !== selected && tryMove(selected, sq)) return;
  if (!isOwn(state.board[sq])) { selected = -1; render(); return; }

  const wasSelected = sq === selected;
  selected = sq;
  render();
  drag = { sq, wasSelected, x: e.clientX, y: e.clientY, moved: false, img: squares[sq].querySelector('img'), id: e.pointerId };
  boardEl.setPointerCapture(e.pointerId);
});

boardEl.addEventListener('pointermove', (e) => {
  if (!drag || e.pointerId !== drag.id) return;
  const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
  if (!drag.moved && Math.hypot(dx, dy) < 5) return;
  drag.moved = true;
  drag.img.classList.add('drag');
  drag.img.style.transform = `translate(${dx}px, ${dy}px) scale(1.08)`;
});

function endDrag(e, cancelled) {
  if (!drag || e.pointerId !== drag.id) return;
  const d = drag; drag = null;
  if (boardEl.hasPointerCapture(e.pointerId)) boardEl.releasePointerCapture(e.pointerId);
  if (!d.moved) { // a plain tap: tapping the selected piece again puts it down
    if (d.wasSelected) { selected = -1; render(); }
    return;
  }
  const to = cancelled ? -1 : sqFromPoint(e.clientX, e.clientY);
  if (to >= 0 && to !== d.sq && tryMove(d.sq, to, { slide: false })) return;
  render(); // not a legal drop: the piece goes back
}
boardEl.addEventListener('pointerup', (e) => endDrag(e, false));
boardEl.addEventListener('pointercancel', (e) => endDrag(e, true));

boardEl.addEventListener('keydown', (e) => {
  const cell = e.target.closest ? e.target.closest('.sq') : null;
  if (!cell) return;
  const cells = [...boardEl.children], i = cells.indexOf(cell);
  const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -8, ArrowDown: 8 }[e.key];
  if (step !== undefined) {
    const j = i + step;
    if (j >= 0 && j < 64 && !(Math.abs(step) === 1 && Math.floor(j / 8) !== Math.floor(i / 8))) cells[j].focus();
    e.preventDefault();
  } else if (e.key === 'Enter' || e.key === ' ') {
    tap(Number(cell.dataset.sq));
    e.preventDefault();
  } else if (e.key === 'Escape') {
    selected = -1; closePromo(); render();
  }
});
document.addEventListener('pointerdown', (e) => { if (!e.target.closest('#promo, #board')) closePromo(); });

// ---------------------------------------------------------------- controls

$('new-white').onclick = () => newGame('w');
$('new-black').onclick = () => newGame('b');
$('start-white').onclick = () => newGame('w');
$('start-black').onclick = () => newGame('b');
$('over-again').onclick = () => newGame(human);
$('over-swap').onclick = () => newGame(human === 'w' ? 'b' : 'w');
$('over-close').onclick = () => { overClosed = true; $('over').classList.add('hidden'); };
$('flip').onclick = () => { flipped = !flipped; closePromo(); buildBoard(); render(); };
$('undo').onclick = async () => {
  if (busy || !state) return;
  const mine = gameId;
  busy = true; selected = -1; closePromo();
  const s = await call('Undo', Math.min(state.turn === human ? 2 : 1, state.ply));
  if (mine !== gameId) return;
  state = s; busy = false;
  render();
  engineTurn();
};

function setLevel(name) {
  level = name;
  localStorage.setItem('chess_level', name);
  for (const b of $('levels').children) b.setAttribute('aria-checked', String(b.dataset.level === name));
  $('level-note').textContent = LEVEL_NOTES[name];
}
for (const b of $('levels').children) b.onclick = () => setLevel(b.dataset.level);
setLevel(level);

buildBoard();
