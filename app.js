/* ================= ChessCraft UI ================= */
(function () {
  'use strict';

  const E = window.ChessEngine;
  const S = window.ChessSound;
  const FILES = 'abcdefgh';
  const PIECE_LETTER = ' PNBRQK';

  const $ = id => document.getElementById(id);
  const boardEl = $('board');

  const DEFAULTS = {
    level: 'club', color: 'white', time: '0', theme: 'green',
    sound: true, coords: true, evalBar: true, legal: true
  };

  function loadSettings() {
    try { return Object.assign({}, DEFAULTS, JSON.parse(localStorage.getItem('chesscraft_settings') || '{}')); }
    catch (_) { return Object.assign({}, DEFAULTS); }
  }
  function saveSettings() {
    try { localStorage.setItem('chesscraft_settings', JSON.stringify(settings)); } catch (_) {}
  }

  let settings = loadSettings();
  let game = new E.Game();
  let gameId = 0;                 // guards against stale AI callbacks
  let playerColor = E.WHITE;
  let flipped = false;
  let aiLevel = settings.level;
  let timeControl = parseTime(settings.time);
  let clocks = { [E.WHITE]: 0, [E.BLACK]: 0 };
  let clockTimer = null, lastClockTick = 0;
  let snapshots = [game.fen()];
  let moveRecords = [];           // { san, from, to, piece, captured, flags, color, fen, clocksBefore }
  let selected = -1, legalForSelected = [];
  let pendingPromotion = null;
  let aiThinking = false, aiTimeout = null;
  let hintMove = null, hintTimeout = null;
  let previewPly = null;          // null = live
  let gameOver = false;

  const squares = [];

  /* ---------------- Setup ---------------- */
  function parseTime(str) {
    if (!str || str === '0') return { initial: 0, inc: 0 };
    const [secs, inc] = str.split('+').map(Number);
    return { initial: secs, inc: inc || 0 };
  }
  function formatTime(ms) {
    if (!timeControl.initial) return '∞';
    const total = Math.max(0, Math.ceil(ms / 1000));
    const m = Math.floor(total / 60);
    const s = total % 60;
    if (m >= 60) {
      const h = Math.floor(m / 60);
      return h + ':' + String(m % 60).padStart(2, '0') + ':' + String(s).padStart(2, '0');
    }
    return String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
  }

  function buildBoard() {
    boardEl.innerHTML = '';
    for (let i = 0; i < 64; i++) {
      const sq = document.createElement('div');
      sq.className = 'square';
      sq.dataset.sq = String(i);
      sq.setAttribute('role', 'gridcell');
      boardEl.appendChild(sq);
      squares.push(sq);
    }
    boardEl.addEventListener('click', onSquareClick);
    boardEl.addEventListener('dragstart', onDragStart);
    boardEl.addEventListener('dragover', onDragOver);
    boardEl.addEventListener('dragleave', onDragLeave);
    boardEl.addEventListener('drop', onDrop);
    boardEl.addEventListener('dragend', onDragEnd);
  }

  function openModal(id) { $(id).classList.remove('hidden'); }
  function closeModal(id) {
    $(id).classList.add('hidden');
    if (id === 'promoModal' && pendingPromotion) {
      pendingPromotion = null;
      renderBoard();
    }
  }
  function anyModalOpen() {
    return !!document.querySelector('.modal-backdrop:not(.hidden)');
  }
  function toast(msg) {
    const c = $('toastContainer');
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = msg;
    c.appendChild(el);
    setTimeout(() => { el.style.opacity = '0'; el.style.transition = 'opacity .25s'; }, 2200);
    setTimeout(() => el.remove(), 2500);
  }

  /* ---------------- Game lifecycle ---------------- */
  function startNewGame(opts) {
    gameId++;
    clearTimeout(aiTimeout);
    clearInterval(clockTimer);
    aiThinking = false;
    clearHint();
    hidePromotion();

    settings.level = opts.level || settings.level;
    settings.color = opts.color || settings.color;
    settings.time = opts.time !== undefined ? String(opts.time) : settings.time;
    saveSettings();

    aiLevel = settings.level;
    timeControl = parseTime(settings.time);
    playerColor = settings.color === 'random' ? (Math.random() < 0.5 ? E.WHITE : E.BLACK)
      : (settings.color === 'black' ? E.BLACK : E.WHITE);
    flipped = playerColor === E.BLACK;

    game = new E.Game();
    snapshots = [game.fen()];
    moveRecords = [];
    selected = -1;
    legalForSelected = [];
    pendingPromotion = null;
    gameOver = false;
    previewPly = null;

    clocks[E.WHITE] = timeControl.initial * 1000;
    clocks[E.BLACK] = timeControl.initial * 1000;
    $('gameOverModal').classList.add('hidden');
    $('aiLevelBadge').textContent = E.LEVELS[aiLevel].label + ' · ' + E.LEVELS[aiLevel].elo.replace('~', '');
    $('gameSubtitle').textContent = E.LEVELS[aiLevel].label + ' · ' + (timeControl.initial ? formatTime(timeControl.initial * 1000) + '+' + timeControl.inc : 'Unlimited');
    $('quickLevel').value = aiLevel;
    $('liveDot').classList.remove('ended');
    $('thinkingBadge').classList.add('hidden');

    updatePlayerLabels();
    renderAll();
    startClock();

    if (playerColor === E.BLACK) scheduleAI();
  }

  function updatePlayerLabels() {
    $('aiName').textContent = 'ChessCraft AI';
    $('aiAvatarLetter').textContent = E.LEVELS[aiLevel].label[0];
    $('topPlayer').querySelector('.avatar-ai').title = 'AI plays ' + (playerColor === E.WHITE ? 'Black' : 'White');
  }

  function displayGame() {
    return previewPly === null ? game : new E.Game(snapshots[previewPly]);
  }

  /* ---------------- Rendering ---------------- */
  function renderAll() {
    renderBoard();
    renderMoveList();
    renderCaptured();
    renderClocks();
    renderEval();
    updateControls();
  }

  function renderBoard() {
    const dg = displayGame();
    const b = dg.board;
    const last = previewPly === null
      ? (moveRecords.length ? moveRecords[moveRecords.length - 1] : null)
      : (previewPly > 0 ? moveRecords[previewPly - 1] : null);
    const checkSq = dg.isCheck() ? dg.kingSquare(dg.turn) : -1;
    const canInteract = !gameOver && !aiThinking && !previewPly && !pendingPromotion && dg.turn === playerColor;
    const showLegal = settings.legal && selected >= 0 && canInteract;
    const legalTargets = showLegal ? new Set(legalForSelected.map(m => m.to)) : null;
    const legalCaptures = showLegal
      ? new Set(legalForSelected.filter(m => m.flags & (E.FLAG.CAPTURE | E.FLAG.EP)).map(m => m.to)) : null;

    for (let sq = 0; sq < 64; sq++) {
      const el = squares[sq];
      const r = sq >> 3, f = sq & 7;
      const visRow = flipped ? 7 - r : r;
      const visCol = flipped ? 7 - f : f;
      el.style.gridRow = String(visRow + 1);
      el.style.gridColumn = String(visCol + 1);

      let cls = 'square ' + ((r + f) % 2 === 0 ? 'light' : 'dark');
      if (last && (sq === last.from || sq === last.to)) cls += ' last';
      if (sq === selected) cls += ' selected';
      if (sq === checkSq) cls += ' check';
      if (hintMove && (sq === hintMove.from || sq === hintMove.to)) {
        cls += sq === hintMove.from ? ' hint-from' : ' hint-to';
      }
      if (legalTargets && legalTargets.has(sq)) {
        cls += legalCaptures.has(sq) ? ' hint-capture' : ' hint-quiet';
      }
      if (canInteract && b[sq] && E.colorOf(b[sq]) === playerColor) cls += ' draggable';
      el.className = cls;
      el.draggable = canInteract && !!b[sq] && E.colorOf(b[sq]) === playerColor;

      el.innerHTML = '';
      const p = b[sq];
      if (p) {
        const img = document.createElement('img');
        img.className = 'piece';
        img.src = 'pieces/' + (p > 0 ? 'w' : 'b') + PIECE_LETTER[Math.abs(p)] + '.svg';
        img.alt = (p > 0 ? 'White ' : 'Black ') + PIECE_LETTER[Math.abs(p)];
        img.draggable = false;
        el.appendChild(img);
      }
      if (visCol === 0) {
        const c = document.createElement('span');
        c.className = 'coord coord-rank';
        c.textContent = String(8 - r);
        el.appendChild(c);
      }
      if (visRow === 7) {
        const c = document.createElement('span');
        c.className = 'coord coord-file';
        c.textContent = FILES[f];
        el.appendChild(c);
      }
    }
  }

  function renderMoveList() {
    const list = $('movesList');
    if (!moveRecords.length) {
      list.innerHTML = '<div class="empty-moves">Make your first move to start the game</div>';
    } else {
      let html = '';
      for (let i = 0; i < moveRecords.length; i += 2) {
        const w = moveRecords[i];
        const bl = moveRecords[i + 1];
        const cur = previewPly === null ? moveRecords.length : previewPly;
        html += '<div class="move-row"><span class="move-num">' + (i / 2 + 1) + '.</span>' +
          '<button class="move-cell' + (cur === i + 1 ? ' current' : '') + '" data-ply="' + (i + 1) + '">' + w.san + '</button>' +
          (bl ? '<button class="move-cell' + (cur === i + 2 ? ' current' : '') + '" data-ply="' + (i + 2) + '">' + bl.san + '</button>' : '<span></span>') +
          '</div>';
      }
      list.innerHTML = html;
      if (previewPly === null) list.scrollTop = list.scrollHeight;
    }
    const ply = previewPly === null ? moveRecords.length : previewPly;
    $('movesLabel').textContent = previewPly === null ? 'Moves' : 'Review · Move ' + Math.ceil(ply / 2);
    $('firstMove').disabled = ply === 0;
    $('prevMove').disabled = ply === 0;
    $('nextMove').disabled = ply === moveRecords.length;
    $('lastMove').disabled = previewPly === null;
  }

  function renderCaptured() {
    const start = { [E.PAWN]: 8, [E.KNIGHT]: 2, [E.BISHOP]: 2, [E.ROOK]: 2, [E.QUEEN]: 1 };
    const cur = { [E.WHITE]: {}, [E.BLACK]: {} };
    for (let t = 1; t <= 5; t++) { cur[E.WHITE][t] = 0; cur[E.BLACK][t] = 0; }
    const b = game.board;
    for (let sq = 0; sq < 64; sq++) {
      const p = b[sq];
      if (!p || Math.abs(p) === E.KING) continue;
      cur[E.colorOf(p)][Math.abs(p)]++;
    }
    const capturedBy = color => {
      const enemy = -color;
      const list = [];
      for (let t = 5; t >= 1; t--) {
        const n = start[t] - cur[enemy][t];
        for (let i = 0; i < n; i++) list.push((enemy > 0 ? 'w' : 'b') + PIECE_LETTER[t]);
      }
      return list;
    };
    const byYou = capturedBy(playerColor);
    const byAI = capturedBy(-playerColor);
    const fill = (el, arr) => {
      el.innerHTML = arr.length ? arr.map(c => '<img src="pieces/' + c + '.svg" alt="">').join('')
        : '<span class="captured-empty">No captures</span>';
    };
    fill($('youCaptured'), byYou);
    fill($('aiCaptured'), byAI);

    const val = c => c.reduce((s, code) => s + E.VALUE[PIECE_LETTER.indexOf(code[1].toUpperCase())], 0);
    const diff = val(byYou) - val(byAI);
    const adv = diff > 0 ? '+' + (diff / 100) : '';
    $('youMaterial').textContent = adv;
    // show material advantage on AI bar too if AI is ahead
    let aiAdv = $('aiMaterial');
    if (!aiAdv) {
      aiAdv = document.createElement('span');
      aiAdv.className = 'material-adv';
      aiAdv.id = 'aiMaterial';
      $('aiLevelBadge').after(aiAdv);
    }
    aiAdv.textContent = diff < 0 ? '+' + (-diff / 100) : '';
  }

  function renderClocks() {
    const wEl = $('youClock'), bEl = $('aiClock');
    const yourEl = playerColor === E.WHITE ? wEl : bEl;
    const aiEl = playerColor === E.WHITE ? bEl : wEl;
    yourEl.textContent = formatTime(clocks[playerColor]);
    aiEl.textContent = formatTime(clocks[-playerColor]);
    [wEl, bEl].forEach(el => el.classList.remove('active', 'low'));
    if (!gameOver && !previewPly) {
      const active = game.turn === E.WHITE ? wEl : bEl;
      active.classList.add('active');
      if (timeControl.initial && clocks[game.turn] < 20000) active.classList.add('low');
    }
  }

  function renderEval() {
    const dg = displayGame();
    const ev = E.evaluate(dg);
    const pct = 50 + 45 * (2 / (1 + Math.exp(-ev / 400)) - 1);
    $('evalWhite').style.height = pct.toFixed(1) + '%';
    $('evalBar').classList.toggle('black-leading', ev < 0);
    const txt = (ev / 100).toFixed(1);
    $('evalScore').textContent = ev > 0 ? '+' + txt : txt;
  }

  function updateControls() {
    const live = previewPly === null;
    $('undoBtn').disabled = !moveRecords.length || aiThinking;
    $('hintBtn').disabled = gameOver || aiThinking || !live || game.turn !== playerColor;
    $('resignBtn').disabled = gameOver || !moveRecords.length;
    $('liveDot').classList.toggle('ended', gameOver);
  }

  /* ---------------- Clocks ---------------- */
  function startClock() {
    clearInterval(clockTimer);
    if (!timeControl.initial) { renderClocks(); return; }
    lastClockTick = performance.now();
    clockTimer = setInterval(() => {
      const now = performance.now();
      const dt = now - lastClockTick;
      lastClockTick = now;
      if (gameOver || previewPly !== null || anyModalOpen()) return;
      if (dt > 1000) return; // ignore long pauses (tab backgrounded)
      clocks[game.turn] -= dt;
      if (clocks[game.turn] <= 0) {
        clocks[game.turn] = 0;
        renderClocks();
        const winner = -game.turn;
        finishGame({ result: winner === E.WHITE ? '1-0' : '0-1', winner,
          reason: 'Time out · ' + (winner === playerColor ? 'You won' : 'AI won') });
        return;
      }
      renderClocks();
    }, 100);
  }

  function beforeMoveClock() {
    const now = performance.now();
    if (timeControl.initial && !anyModalOpen()) {
      clocks[game.turn] -= (now - lastClockTick);
    }
    lastClockTick = now;
    return { [E.WHITE]: clocks[E.WHITE], [E.BLACK]: clocks[E.BLACK] };
  }

  /* ---------------- Moves & input ---------------- */
  function canPlayerAct() {
    return !gameOver && !aiThinking && previewPly === null && !pendingPromotion &&
      !anyModalOpen() && game.turn === playerColor;
  }

  function updateSelectionClasses() {
    const showLegal = settings.legal && selected >= 0;
    const targets = showLegal ? new Set(legalForSelected.map(m => m.to)) : new Set();
    const captures = showLegal
      ? new Set(legalForSelected.filter(m => m.flags & (E.FLAG.CAPTURE | E.FLAG.EP)).map(m => m.to)) : new Set();
    for (let sq = 0; sq < 64; sq++) {
      squares[sq].classList.toggle('selected', sq === selected);
      squares[sq].classList.toggle('hint-quiet', targets.has(sq) && !captures.has(sq));
      squares[sq].classList.toggle('hint-capture', captures.has(sq));
    }
  }

  function onSquareClick(ev) {
    const cell = ev.target.closest('.square');
    if (!cell) return;
    const sq = Number(cell.dataset.sq);
    if (!canPlayerAct()) return;

    if (selected >= 0) {
      const candidates = legalForSelected.filter(m => m.to === sq);
      if (candidates.length) {
        if (candidates.some(m => m.flags & E.FLAG.PROMO)) {
          pendingPromotion = { from: selected, candidates };
          showPromotionModal(candidates[0].piece);
          return;
        }
        doPlayerMove(candidates[0]);
        return;
      }
    }
    const p = game.board[sq];
    if (p && E.colorOf(p) === playerColor) {
      selected = sq;
      legalForSelected = game.legalMoves().filter(m => m.from === sq);
      S.select();
      updateSelectionClasses();
    } else {
      selected = -1;
      legalForSelected = [];
      updateSelectionClasses();
    }
  }

  function onDragStart(ev) {
    const cell = ev.target.closest('.square');
    if (!cell || !canPlayerAct()) { ev.preventDefault(); return; }
    const sq = Number(cell.dataset.sq);
    const p = game.board[sq];
    if (!p || E.colorOf(p) !== playerColor) { ev.preventDefault(); return; }
    selected = sq;
    legalForSelected = game.legalMoves().filter(m => m.from === sq);
    ev.dataTransfer.effectAllowed = 'move';
    ev.dataTransfer.setData('text/plain', String(sq));
    cell.classList.add('dragging');
    updateSelectionClasses();
  }

  function onDragOver(ev) {
    if (!canPlayerAct() || selected < 0) return;
    const cell = ev.target.closest('.square');
    if (!cell) return;
    const sq = Number(cell.dataset.sq);
    if (legalForSelected.some(m => m.to === sq)) {
      ev.preventDefault();
      ev.dataTransfer.dropEffect = 'move';
      cell.classList.add('drag-over');
    }
  }
  function onDragLeave(ev) {
    const cell = ev.target.closest('.square');
    if (cell) cell.classList.remove('drag-over');
  }
  function onDrop(ev) {
    ev.preventDefault();
    boardEl.querySelectorAll('.drag-over').forEach(e => e.classList.remove('drag-over'));
    if (!canPlayerAct() || selected < 0) return;
    const cell = ev.target.closest('.square');
    if (!cell) return;
    const sq = Number(cell.dataset.sq);
    const candidates = legalForSelected.filter(m => m.to === sq);
    if (!candidates.length) { S.illegal(); return; }
    if (candidates.some(m => m.flags & E.FLAG.PROMO)) {
      pendingPromotion = { from: selected, candidates };
      showPromotionModal(candidates[0].piece);
      return;
    }
    doPlayerMove(candidates[0]);
  }
  function onDragEnd() {
    boardEl.querySelectorAll('.drag-over, .dragging').forEach(e => e.classList.remove('drag-over', 'dragging'));
  }

  function showPromotionModal(piece) {
    const color = piece > 0 ? 'w' : 'b';
    const box = $('promoChoices');
    box.innerHTML = '';
    for (const t of [E.QUEEN, E.ROOK, E.BISHOP, E.KNIGHT]) {
      const b = document.createElement('button');
      b.className = 'promo-choice';
      b.innerHTML = '<img src="pieces/' + color + PIECE_LETTER[t] + '.svg" alt="Promote to ' + PIECE_LETTER[t] + '">';
      b.addEventListener('click', () => {
        const m = pendingPromotion.candidates.find(x => E.typeOf(x.promotion) === t);
        hidePromotion();
        closeModal('promoModal');
        if (m) doPlayerMove(m);
      });
      box.appendChild(b);
    }
    openModal('promoModal');
  }
  function hidePromotion() { pendingPromotion = null; closeModal('promoModal'); }

  function doPlayerMove(m) {
    selected = -1;
    legalForSelected = [];
    clearHint();
    applyMove(m);
  }

  function applyMove(m) {
    const clocksBefore = beforeMoveClock();
    const mover = E.colorOf(m.piece);
    const san = game.move(m);
    if (timeControl.inc && clocksBefore[mover] > 0) clocksBefore[mover] += timeControl.inc * 1000;
    clocks[mover] = clocksBefore[mover];
    lastClockTick = performance.now();

    moveRecords.push({
      san, from: m.from, to: m.to, piece: m.piece, captured: m.captured,
      flags: m.flags, color: mover, fen: game.fen(), clocksBefore
    });
    snapshots.push(game.fen());

    // Sound
    if (game.isCheck()) S.check();
    else if (m.flags & (E.FLAG.KCASTLE | E.FLAG.QCASTLE)) S.castle();
    else if (m.flags & E.FLAG.CAPTURE) S.capture();
    else S.move();

    const st = game.status();
    renderAll();
    if (st.over) { finishGame(st); return; }
    if (game.turn !== playerColor) scheduleAI();
  }

  /* ---------------- AI ---------------- */
  function scheduleAI() {
    aiThinking = true;
    const id = gameId;
    $('thinkingBadge').classList.remove('hidden');
    updateControls();
    clearTimeout(aiTimeout);
    aiTimeout = setTimeout(() => {
      if (id !== gameId) return;
      let result = null;
      try { result = E.findBestMove(game, aiLevel); }
      catch (err) { console.error('AI error:', err); }
      aiThinking = false;
      $('thinkingBadge').classList.add('hidden');
      if (id !== gameId) return;
      if (result && result.move && !gameOver && previewPly === null) {
        applyMove(result.move);
      } else renderAll();
    }, 240 + Math.random() * 180);
  }

  function clearHint() {
    if (hintTimeout) clearTimeout(hintTimeout);
    hintMove = null;
  }

  function showHint() {
    if (!canPlayerAct()) return;
    $('hintBtn').disabled = true;
    setTimeout(() => {
      if (!canPlayerAct()) { updateControls(); return; }
      const res = E.findBestMove(game, aiLevel === 'beginner' ? 'casual' : aiLevel);
      if (!res || !res.move) { updateControls(); return; }
      hintMove = { from: res.move.from, to: res.move.to };
      renderBoard();
      toast('Hint: ' + E.sqName(res.move.from) + ' → ' + E.sqName(res.move.to));
      hintTimeout = setTimeout(() => { hintMove = null; renderBoard(); }, 2500);
      updateControls();
    }, 60);
  }

  function undoMove() {
    if (!moveRecords.length) return;
    gameId++;
    clearTimeout(aiTimeout);
    aiThinking = false;
    $('thinkingBadge').classList.add('hidden');
    clearHint();
    $('gameOverModal').classList.add('hidden');
    gameOver = false;
    previewPly = null;
    selected = -1;
    legalForSelected = [];

    // Take back at least one ply, then keep taking back until it's the player's turn (max 2 plies)
    let undone = 0;
    do {
      if (!moveRecords.length) break;
      const rec = game.undo();
      moveRecords.pop();
      snapshots.pop();
      if (rec) clocks = Object.assign({}, rec.clocksBefore);
      undone++;
    } while (undone < 2 && game.turn !== playerColor);
    lastClockTick = performance.now();
    renderAll();
    if (game.turn !== playerColor) scheduleAI();
    else startClock();
  }

  /* ---------------- End game ---------------- */
  function finishGame(st) {
    gameOver = true;
    clearInterval(clockTimer);
    clearTimeout(aiTimeout);
    aiThinking = false;
    $('thinkingBadge').classList.add('hidden');
    clearHint();
    updateControls();

    const won = st.winner === playerColor;
    const draw = st.winner === 0;
    let title, icon, sub;
    if (draw) {
      title = 'Draw'; icon = '🤝';
      sub = st.reason === 'stalemate' ? 'Stalemate' :
        st.reason === '50-move rule' ? 'Draw by 50-move rule' :
        st.reason === 'threefold repetition' ? 'Draw by repetition' :
        st.reason === 'insufficient material' ? 'Insufficient material' : 'Draw';
    } else if (st.reason === 'resignation') {
      title = won ? 'You Won!' : 'You Resigned';
      icon = won ? '🏆' : '🏳️';
      sub = won ? 'AI resigned' : 'Resignation';
    } else if (st.reason && st.reason.startsWith('Time out')) {
      title = won ? 'You Won!' : 'Time Out';
      icon = won ? '⏱️' : '⏱️';
      sub = won ? 'AI ran out of time' : 'You ran out of time';
    } else {
      title = won ? 'You Won!' : 'You Lost';
      icon = won ? '🏆' : '😔';
      sub = 'Checkmate';
    }
    $('resultIcon').textContent = icon;
    $('resultTitle').textContent = title;
    $('resultSubtitle').textContent = sub;
    $('resultScore').textContent = st.result.replace('1/2-1/2', '½ - ½').replace('1-0', '1 - 0').replace('0-1', '0 - 1');
    S.gameEnd(won);
    setTimeout(() => openModal('gameOverModal'), 400);
  }

  /* ---------------- Move history preview ---------------- */
  function setPreview(ply) {
    if (ply >= moveRecords.length) previewPly = null;
    else previewPly = Math.max(0, ply);
    selected = -1;
    legalForSelected = [];
    clearHint();
    lastClockTick = performance.now();
    renderAll();
  }

  /* ---------------- Event bindings ---------------- */
  function bindUI() {
    document.querySelectorAll('[data-close]').forEach(btn => {
      btn.addEventListener('click', () => closeModal(btn.dataset.close));
    });
    document.querySelectorAll('.modal-backdrop').forEach(bg => {
      bg.addEventListener('click', ev => { if (ev.target === bg) closeModal(bg.id); });
    });

    // Navigation (decorative)
    document.querySelectorAll('.nav-link').forEach(btn => {
      btn.addEventListener('click', () => {
        if (btn.dataset.nav !== 'play') toast(btn.dataset.nav[0].toUpperCase() + btn.dataset.nav.slice(1) + ' coming soon!');
      });
    });
    $('brandLink').addEventListener('click', e => e.preventDefault());

    // New game modal
    $('newGameBtn').addEventListener('click', () => {
      document.querySelectorAll('#levelOptions .option-card').forEach(c =>
        c.classList.toggle('selected', c.dataset.level === settings.level));
      const color = settings.color === 'random' ? 'random' : (playerColor === E.WHITE ? 'white' : 'black');
      document.querySelectorAll('#colorOptions .seg-btn').forEach(c =>
        c.classList.toggle('selected', c.dataset.color === color));
      $('timeSelect').value = settings.time;
      openModal('newGameModal');
    });
    document.querySelectorAll('#levelOptions .option-card').forEach(btn => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('#levelOptions .option-card').forEach(c => c.classList.remove('selected'));
        btn.classList.add('selected');
      });
    });
    document.querySelectorAll('#colorOptions .seg-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('#colorOptions .seg-btn').forEach(c => c.classList.remove('selected'));
        btn.classList.add('selected');
      });
    });
    $('startGameBtn').addEventListener('click', () => {
      const level = document.querySelector('#levelOptions .option-card.selected').dataset.level;
      const color = document.querySelector('#colorOptions .seg-btn.selected').dataset.color;
      const time = $('timeSelect').value;
      closeModal('newGameModal');
      startNewGame({ level, color, time });
    });

    // Controls
    $('flipBtn').addEventListener('click', () => { flipped = !flipped; renderBoard(); });
    $('hintBtn').addEventListener('click', showHint);
    $('undoBtn').addEventListener('click', undoMove);
    $('soundBtn').addEventListener('click', () => {
      settings.sound = !settings.sound;
      S.setEnabled(settings.sound);
      applySettings();
      saveSettings();
      if (settings.sound) S.select();
    });
    $('resignBtn').addEventListener('click', () => {
      if (gameOver || !moveRecords.length) return;
      openModal('resignModal');
    });
    $('confirmResignBtn').addEventListener('click', () => {
      closeModal('resignModal');
      finishGame({ result: playerColor === E.WHITE ? '0-1' : '1-0', winner: -playerColor, reason: 'resignation' });
    });
    $('rematchBtn').addEventListener('click', () => {
      const color = settings.color;
      startNewGame({ level: aiLevel, color, time: settings.time });
    });
    $('resultNewBtn').addEventListener('click', () => {
      closeModal('gameOverModal');
      $('newGameBtn').click();
    });
    $('reviewBtn').addEventListener('click', () => {
      closeModal('gameOverModal');
      setPreview(Math.max(0, moveRecords.length - 1));
    });

    // History navigation
    $('movesList').addEventListener('click', ev => {
      const cell = ev.target.closest('.move-cell');
      if (!cell) return;
      const ply = Number(cell.dataset.ply);
      setPreview(previewPly === ply ? null : ply);
    });
    $('firstMove').addEventListener('click', () => setPreview(0));
    $('prevMove').addEventListener('click', () => setPreview((previewPly === null ? moveRecords.length : previewPly) - 1));
    $('nextMove').addEventListener('click', () => setPreview((previewPly === null ? 0 : previewPly) + 1));
    $('lastMove').addEventListener('click', () => setPreview(moveRecords.length));

    // Theme swatches
    document.querySelectorAll('#themeSwatches .swatch').forEach(btn => {
      btn.addEventListener('click', () => {
        settings.theme = btn.dataset.theme;
        applySettings();
        saveSettings();
      });
    });
    $('quickLevel').addEventListener('change', ev => {
      aiLevel = ev.target.value;
      settings.level = aiLevel;
      $('aiLevelBadge').textContent = E.LEVELS[aiLevel].label + ' · ' + E.LEVELS[aiLevel].elo.replace('~', '');
      $('gameSubtitle').textContent = E.LEVELS[aiLevel].label + ' · ' + (timeControl.initial ? formatTime(timeControl.initial * 1000) + '+' + timeControl.inc : 'Unlimited');
      updatePlayerLabels();
      saveSettings();
      toast('AI level set to ' + E.LEVELS[aiLevel].label);
    });

    // Settings modal
    $('settingsBtn').addEventListener('click', () => {
      $('settingSound').checked = settings.sound;
      $('settingCoords').checked = settings.coords;
      $('settingEval').checked = settings.evalBar;
      $('settingLegal').checked = settings.legal;
      openModal('settingsModal');
    });
    $('settingSound').addEventListener('change', e => { settings.sound = e.target.checked; S.setEnabled(settings.sound); applySettings(); saveSettings(); });
    $('settingCoords').addEventListener('change', e => { settings.coords = e.target.checked; applySettings(); saveSettings(); });
    $('settingEval').addEventListener('change', e => { settings.evalBar = e.target.checked; applySettings(); saveSettings(); });
    $('settingLegal').addEventListener('change', e => { settings.legal = e.target.checked; applySettings(); saveSettings(); });

    // Keyboard
    document.addEventListener('keydown', ev => {
      if (ev.key === 'Escape') {
        document.querySelectorAll('.modal-backdrop:not(.hidden)').forEach(m => closeModal(m.id));
        if (selected >= 0) { selected = -1; legalForSelected = []; updateSelectionClasses(); }
      }
      if (ev.target.tagName === 'INPUT' || ev.target.tagName === 'SELECT') return;
      if (ev.key === 'ArrowLeft') setPreview((previewPly === null ? moveRecords.length : previewPly) - 1);
      if (ev.key === 'ArrowRight' && previewPly !== null) setPreview(previewPly + 1);
    });
  }

  function applySettings() {
    boardEl.className = 'board theme-' + settings.theme;
    document.body.classList.toggle('no-coords', !settings.coords);
    document.body.classList.toggle('no-eval', !settings.evalBar);
    document.querySelectorAll('#themeSwatches .swatch').forEach(b =>
      b.classList.toggle('active', b.dataset.theme === settings.theme));
    S.setEnabled(settings.sound);
    $('soundLabel').textContent = settings.sound ? 'Sound On' : 'Sound Off';
    $('soundBtn').classList.toggle('muted-off', !settings.sound);
    $('soundWaves').style.display = settings.sound ? '' : 'none';
    renderBoard();
  }

  /* ---------------- Init ---------------- */
  buildBoard();
  bindUI();
  applySettings();
  startNewGame({});
})();
