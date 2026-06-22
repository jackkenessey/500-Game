/* 500 card game client: rendering, selection, and socket actions. */
(function () {
  const SUIT_SYMBOL = { hearts: '♥', diamonds: '♦', clubs: '♣', spades: '♠' };
  const RANK_LABEL = { 11: 'J', 12: 'Q', 13: 'K', 14: 'A' };

  const params = new URLSearchParams(location.search);
  const roomId = (params.get('room') || '').toUpperCase();

  let socket = null;
  let myPlayerId = sessionStorage.getItem('pid_' + roomId) || null;
  let state = null;
  let selected = new Set();        // selected hand card keys
  let mode = 'none';               // 'none' | 'pickup' | 'add' | 'rummy'
  let rummySel = new Set();        // selected discard indices (rummy)
  let pickupSel = new Set();       // selected discard indices to use in a pickup run
  let handOrder = [];              // card keys in the player's chosen hand order
  let drag = null;                 // active hand drag-and-drop state

  // ---- DOM refs ----
  const $ = (id) => document.getElementById(id);
  const nameOverlay = $('nameOverlay');
  const waitOverlay = $('waitOverlay');
  const resultOverlay = $('resultOverlay');
  const board = $('board');

  $('roomCodeLabel').textContent = roomId;

  // ---- Name entry ----
  function start() {
    if (!roomId) { location.href = '/'; return; }
    const stored = sessionStorage.getItem('name_' + roomId);
    if (stored) $('nameInput').value = stored;
    $('enterBtn').addEventListener('click', enter);
    $('nameInput').addEventListener('keydown', e => { if (e.key === 'Enter') enter(); });
  }

  function enter() {
    const name = $('nameInput').value.trim() || 'Player';
    sessionStorage.setItem('name_' + roomId, name);
    nameOverlay.classList.add('hidden');
    connect(name);
  }

  function connect(name) {
    socket = io();
    socket.on('connect', () => {
      socket.emit('join', { roomId, name, playerId: myPlayerId });
    });
    socket.on('joined', (d) => {
      myPlayerId = d.playerId;
      sessionStorage.setItem('pid_' + roomId, myPlayerId);
    });
    socket.on('state', (s) => { state = s; render(); });
    socket.on('errorMsg', (m) => toast(m, 'err'));
  }

  // ---- Card rendering ----
  function rankText(rank) { return RANK_LABEL[rank] || String(rank); }
  function suitColor(suit) { return (suit === 'hearts' || suit === 'diamonds') ? 'red' : 'black'; }

  function cardEl(card, opts = {}) {
    const el = document.createElement('div');
    el.className = 'card ' + suitColor(card.suit);
    if (opts.mini) el.classList.add('mini');
    if (opts.owner !== undefined && opts.owner !== null) el.classList.add('owner' + opts.owner);
    const sym = SUIT_SYMBOL[card.suit];
    const r = rankText(card.rank);
    if (opts.mini) {
      el.innerHTML = `<div class="center">${r}${sym}</div>`;
    } else {
      el.innerHTML =
        `<div class="corner tl">${r}<small>${sym}</small></div>` +
        `<div class="center">${sym}</div>` +
        `<div class="corner br">${r}<small>${sym}</small></div>`;
    }
    return el;
  }

  function key(card) { return `${card.suit}_${card.rank}`; }

  // ---- Main render ----
  function render() {
    if (!state) return;
    if (drag && drag.active) return; // don't rebuild the hand mid-drag

    // Overlays
    if (state.gameOver) { showResult(); return; }
    if (state.roundOver) { showResult(); return; }
    resultOverlay.classList.add('hidden');

    if (!state.started || !state.opp_info) {
      showWaiting('Waiting for opponent…', 'Share this link so a friend can join:');
      board.classList.add('hidden');
      return;
    }
    if (state.paused) {
      showWaiting('Game paused', (state.opp_info && !state.opp_info.connected)
        ? `${state.opp_info.name} disconnected. Waiting up to 5 minutes for them to reconnect…`
        : 'Waiting for both players…');
      // still show board behind? keep simple: show board too
    } else {
      waitOverlay.classList.add('hidden');
    }

    board.classList.remove('hidden');

    // Opponent
    $('oppName').textContent = state.opp_info.name;
    $('oppScore').textContent = state.opp_info.score;
    $('oppRound').textContent = state.roundPoints[1 - state.you];
    $('oppDot').className = 'dot' + (state.opp_info.connected ? ' connected' : '');
    const oppCards = $('oppCards');
    oppCards.innerHTML = '';
    for (let i = 0; i < state.opp_info.handCount; i++) {
      const b = document.createElement('div');
      b.className = 'card back mini';
      oppCards.appendChild(b);
    }
    if (state.opp_info.handCount === 0) oppCards.innerHTML = '<span class="empty-note">no cards</span>';

    // Me
    $('myName').textContent = state.you_info.name + ' (you)';
    $('myScore').textContent = state.you_info.score;
    $('myRound').textContent = state.roundPoints[state.you];

    // Banner
    const banner = $('banner');
    banner.className = 'banner';
    if (state.paused) { banner.textContent = '⏸ Game paused — opponent disconnected'; banner.classList.add('paused'); }
    else if (state.yourTurn) {
      banner.classList.add('your-turn');
      let t = state.phase === 'draw' ? 'Your turn — DRAW a card' : 'Your turn — play runs, then DISCARD';
      if (state.finalTurns != null) t += '  •  FINAL TURNS';
      banner.textContent = t;
    } else {
      banner.textContent = `Waiting for ${state.opp_info.name}…`;
      if (state.message) banner.textContent += '  ' + state.message;
    }

    renderRuns();
    renderDiscard();
    $('drawCount').textContent = state.deckCount;
    $('drawPile').classList.toggle('disabled', !(state.yourTurn && state.phase === 'draw' && state.deckCount > 0));

    renderHand();
    renderActions();
    updateModeUI();
  }

  function renderRuns() {
    const wrap = $('runs');
    wrap.innerHTML = '';
    if (!state.runs.length) { wrap.innerHTML = '<span class="empty-note">No runs on the table yet.</span>'; return; }
    state.runs.forEach(run => {
      const g = document.createElement('div');
      g.className = 'run-group';
      const cards = document.createElement('div');
      cards.className = 'run-cards';
      run.cards.forEach(c => cards.appendChild(cardEl(c, { owner: c.owner })));
      g.appendChild(cards);
      const owners = [...new Set(run.cards.map(c => c.owner))]
        .map(o => o === state.you ? 'you' : (state.opp_info ? state.opp_info.name : 'opp'));
      const meta = document.createElement('div');
      meta.className = 'run-meta';
      meta.textContent = (run.type === 'set' ? 'Set' : 'Run') + ' • ' + owners.join(' + ');
      g.appendChild(meta);

      if (mode === 'add' && state.yourTurn && state.phase === 'play') {
        g.classList.add('clickable');
        g.addEventListener('click', () => doAddToRun(run.id));
      }
      wrap.appendChild(g);
    });
  }

  function renderDiscard() {
    const row = $('discard');
    row.innerHTML = '';
    const selectable = (mode === 'pickup' || mode === 'rummy') && state.yourTurn !== undefined;
    row.classList.toggle('selectable', (mode === 'pickup' && state.yourTurn) || mode === 'rummy');
    const hint = $('discardHint');
    if (mode === 'pickup') hint.textContent = '— click cards here (and in your hand) that form a run with the discard. Everything right of your left-most pick comes too.';
    else if (mode === 'rummy') hint.textContent = '— click cards that form a run, then confirm';
    else hint.textContent = state.discard.length ? '' : '(empty)';

    const pickupTarget = pickupSel.size ? Math.min(...pickupSel) : null;
    state.discard.forEach((c, i) => {
      const el = cardEl(c);
      if (mode === 'pickup' && state.yourTurn && state.phase === 'draw') {
        if (pickupSel.has(i)) el.classList.add('discard-selected');
        else if (pickupTarget != null && i > pickupTarget) el.classList.add('discard-sweep');
        el.addEventListener('click', () => togglePickup(i));
      } else if (mode === 'rummy') {
        if (rummySel.has(i)) el.classList.add('discard-selected');
        el.addEventListener('click', () => toggleRummy(i));
      }
      row.appendChild(el);
    });
  }

  // Reconcile the player's chosen ordering with the current hand from the
  // server: keep existing positions, drop cards no longer held, and append any
  // newly drawn cards (sorted by suit/rank) at the end.
  function orderedHand() {
    const byKey = new Map(state.yourHand.map(c => [key(c), c]));
    const kept = handOrder.filter(k => byKey.has(k));
    const have = new Set(kept);
    const order = { spades: 0, hearts: 1, clubs: 2, diamonds: 3 };
    const fresh = state.yourHand
      .filter(c => !have.has(key(c)))
      .sort((a, b) => (order[a.suit] - order[b.suit]) || (a.rank - b.rank))
      .map(key);
    handOrder = [...kept, ...fresh];
    return handOrder.map(k => byKey.get(k));
  }

  function renderHand() {
    const hand = $('hand');
    hand.innerHTML = '';
    orderedHand().forEach(c => {
      const el = cardEl(c);
      const k = key(c);
      el.dataset.key = k;
      if (selected.has(k)) el.classList.add('selected');
      el.addEventListener('pointerdown', (e) => onHandPointerDown(e, k, el));
      hand.appendChild(el);
    });
  }

  function toggleSelect(k) {
    if (selected.has(k)) selected.delete(k); else selected.add(k);
    render();
  }

  // ---- Hand drag-and-drop reordering (purely client-side) ----
  const HOLD_MS = 180;        // press-and-hold (mouse) before a card lifts
  const HOLD_MS_TOUCH = 350;  // long-press (touch) before a card lifts
  const MOVE_START = 8;       // px of movement that counts as a drag, not a tap

  function removeDragListeners() {
    window.removeEventListener('pointermove', onHandPointerMove);
    window.removeEventListener('pointerup', onHandPointerUp);
    window.removeEventListener('pointercancel', onHandPointerUp);
  }

  function onHandPointerDown(e, k, el) {
    if (e.button != null && e.button !== 0) return; // primary button / touch only
    drag = {
      key: k, el, pointerId: e.pointerId, touch: e.pointerType === 'touch',
      startX: e.clientX, startY: e.clientY, lastX: e.clientX, lastY: e.clientY,
      active: false, ghost: null, activeSlot: null, holdTimer: null,
    };
    const holdMs = drag.touch ? HOLD_MS_TOUCH : HOLD_MS;
    drag.holdTimer = setTimeout(() => { if (drag && !drag.active) beginDrag(); }, holdMs);
    try { el.setPointerCapture(e.pointerId); } catch (_) {}
    window.addEventListener('pointermove', onHandPointerMove);
    window.addEventListener('pointerup', onHandPointerUp);
    window.addEventListener('pointercancel', onHandPointerUp);
  }

  function onHandPointerMove(e) {
    if (!drag || e.pointerId !== drag.pointerId) return;
    drag.lastX = e.clientX; drag.lastY = e.clientY;
    if (!drag.active) {
      const dist = Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY);
      if (dist > MOVE_START) {
        if (drag.touch) { cancelDrag(); return; } // moved before long-press: let it be a scroll/tap
        beginDrag();
      }
      if (!drag || !drag.active) return;
    }
    e.preventDefault();
    moveGhost(e.clientX, e.clientY);
    updateActiveSlot(e.clientX);
  }

  function onHandPointerUp(e) {
    if (!drag || e.pointerId !== drag.pointerId) return;
    clearTimeout(drag.holdTimer);
    removeDragListeners();
    try { drag.el.releasePointerCapture(drag.pointerId); } catch (_) {}
    const cancelled = e.type === 'pointercancel';
    let tapKey = null;
    if (drag.active) {
      if (drag.ghost) drag.ghost.remove();
      drag.el.classList.remove('dragging');
      if (!cancelled && drag.activeSlot != null) reorderHand(drag.key, drag.activeSlot);
    } else if (!cancelled) {
      const moved = Math.hypot(drag.lastX - drag.startX, drag.lastY - drag.startY);
      if (moved <= MOVE_START) tapKey = drag.key; // a tap toggles selection
    }
    drag = null;
    if (tapKey) toggleSelect(tapKey); else render();
  }

  function cancelDrag() {
    if (!drag) return;
    clearTimeout(drag.holdTimer);
    removeDragListeners();
    try { drag.el.releasePointerCapture(drag.pointerId); } catch (_) {}
    if (drag.ghost) drag.ghost.remove();
    drag.el.classList.remove('dragging');
    drag = null;
  }

  function beginDrag() {
    if (!drag) return;
    clearTimeout(drag.holdTimer);
    drag.active = true;
    const rect = drag.el.getBoundingClientRect();
    drag.offsetX = drag.lastX - rect.left;
    drag.offsetY = drag.lastY - rect.top;
    drag.el.classList.add('dragging');
    const ghost = drag.el.cloneNode(true);
    ghost.classList.add('drag-ghost');
    ghost.classList.remove('dragging', 'selected');
    ghost.style.width = rect.width + 'px';
    ghost.style.height = rect.height + 'px';
    document.body.appendChild(ghost);
    drag.ghost = ghost;
    buildArrows();
    moveGhost(drag.lastX, drag.lastY);
    updateActiveSlot(drag.lastX);
  }

  function moveGhost(x, y) {
    if (!drag || !drag.ghost) return;
    drag.ghost.style.left = (x - drag.offsetX) + 'px';
    drag.ghost.style.top = (y - drag.offsetY) + 'px';
  }

  // Insert a drop-indicator arrow before each card and one after the last.
  function buildArrows() {
    const hand = $('hand');
    drag.cardEls = [...hand.querySelectorAll('.card')];
    drag.arrows = [];
    drag.cardEls.forEach((cEl, i) => {
      const a = makeArrow(i);
      hand.insertBefore(a, cEl);
      drag.arrows.push(a);
    });
    const tail = makeArrow(drag.cardEls.length);
    hand.appendChild(tail);
    drag.arrows.push(tail);
  }

  function makeArrow(slot) {
    const a = document.createElement('div');
    a.className = 'drop-arrow';
    a.dataset.slot = String(slot);
    a.textContent = '▾';
    return a;
  }

  function updateActiveSlot(x) {
    if (!drag || !drag.cardEls) return;
    const centers = drag.cardEls.map(el => {
      const r = el.getBoundingClientRect();
      return r.left + r.width / 2;
    });
    let slot = centers.findIndex(cx => x < cx);
    if (slot === -1) slot = centers.length;
    drag.activeSlot = slot;
    drag.arrows.forEach(a => a.classList.toggle('active', Number(a.dataset.slot) === slot));
  }

  function reorderHand(k, slot) {
    const oldIndex = handOrder.indexOf(k);
    if (oldIndex === -1) return;
    const without = handOrder.filter(x => x !== k);
    const insertAt = slot > oldIndex ? slot - 1 : slot;
    without.splice(insertAt, 0, k);
    handOrder = without;
  }

  function renderActions() {
    const yt = state.yourTurn && !state.paused;
    const draw = yt && state.phase === 'draw';
    const play = yt && state.phase === 'play';
    setAct('draw', draw && state.deckCount > 0);
    setAct('pickup', draw && state.discard.length > 0);
    setAct('lay', play && selected.size >= 3);
    setAct('add', play && selected.size >= 1 && state.runs.length > 0);
    setAct('discard', play && selected.size === 1);
    setAct('rummy', state.started && !state.roundOver && !state.gameOver && !state.paused && state.discard.length >= 3);
  }

  function setAct(act, enabled) {
    const btn = document.querySelector(`[data-act="${act}"]`);
    if (btn) btn.disabled = !enabled;
  }

  function updateModeUI() {
    document.querySelectorAll('[data-act]').forEach(b => b.classList.remove('active-mode'));
    if (mode === 'pickup') markMode('pickup');
    if (mode === 'add') markMode('add');
    if (mode === 'rummy') markMode('rummy');

    // Inject confirm/cancel for rummy
    removeTempButtons();
    if (mode === 'rummy') {
      addTempButton('Confirm Rummy (' + rummySel.size + ')', () => doRummy(), 'btn-primary');
      addTempButton('Cancel', () => { setMode('none'); }, '');
    } else if (mode === 'pickup') {
      addTempButton('Confirm Pickup (' + (selected.size + pickupSel.size) + ')', () => doPickup(), 'btn-primary');
      addTempButton('Cancel', () => { setMode('none'); }, '');
    } else if (mode === 'add') {
      addTempButton('Cancel', () => { setMode('none'); }, '');
    }
  }
  function markMode(act) {
    const btn = document.querySelector(`[data-act="${act}"]`);
    if (btn) btn.classList.add('active-mode');
  }
  function removeTempButtons() {
    document.querySelectorAll('.temp-btn').forEach(b => b.remove());
  }
  function addTempButton(label, fn, cls) {
    const btn = document.createElement('button');
    btn.className = 'btn temp-btn ' + cls;
    btn.textContent = label;
    btn.addEventListener('click', fn);
    $('actions').appendChild(btn);
  }

  function setMode(m) {
    mode = m;
    rummySel = new Set();
    pickupSel = new Set();
    render();
  }

  // ---- Actions ----
  document.querySelectorAll('[data-act]').forEach(btn => {
    btn.addEventListener('click', () => handleAct(btn.dataset.act));
  });
  $('drawPile').addEventListener('click', () => {
    if (state && state.yourTurn && state.phase === 'draw' && state.deckCount > 0) socket.emit('drawFromPile');
  });

  function handleAct(act) {
    if (!state) return;
    switch (act) {
      case 'draw':
        setMode('none');
        socket.emit('drawFromPile');
        break;
      case 'pickup':
        setMode(mode === 'pickup' ? 'none' : 'pickup');
        break;
      case 'lay':
        socket.emit('layRun', { cards: [...selected] });
        selected.clear();
        setMode('none');
        break;
      case 'add':
        if (selected.size < 1) { toast('Select card(s) from your hand to add.', 'err'); return; }
        setMode(mode === 'add' ? 'none' : 'add');
        break;
      case 'discard':
        if (selected.size !== 1) { toast('Select exactly one card to discard.', 'err'); return; }
        socket.emit('discard', { card: [...selected][0] });
        selected.clear();
        setMode('none');
        break;
      case 'rummy':
        setMode(mode === 'rummy' ? 'none' : 'rummy');
        break;
    }
  }

  function togglePickup(i) {
    if (pickupSel.has(i)) pickupSel.delete(i); else pickupSel.add(i);
    render();
  }

  function doPickup() {
    if (pickupSel.size < 1) { toast('Click the discard card(s) you want to pick up.', 'err'); return; }
    const targetIndex = Math.min(...pickupSel);
    const discardKeys = [...pickupSel].map(i => key(state.discard[i]));
    const runCards = [...selected, ...discardKeys];
    if (runCards.length < 3) { toast('A run needs at least 3 cards.', 'err'); return; }
    socket.emit('pickupDiscard', { targetIndex, runCards });
    selected.clear();
    setMode('none');
  }

  function doAddToRun(runId) {
    socket.emit('addToRun', { runId, cards: [...selected] });
    selected.clear();
    setMode('none');
  }

  function toggleRummy(i) {
    if (rummySel.has(i)) rummySel.delete(i); else rummySel.add(i);
    render();
  }
  function doRummy() {
    if (rummySel.size < 3) { toast('Select at least 3 discard cards forming a run.', 'err'); return; }
    socket.emit('rummy', { indices: [...rummySel] });
    setMode('none');
  }

  // ---- Waiting overlay ----
  function showWaiting(title, text) {
    $('waitTitle').textContent = title;
    $('waitText').textContent = text;
    $('shareLink').value = location.href;
    waitOverlay.classList.remove('hidden');
  }
  $('copyBtn').addEventListener('click', () => {
    const inp = $('shareLink');
    inp.select();
    navigator.clipboard?.writeText(inp.value).then(
      () => toast('Link copied!', 'info'),
      () => { document.execCommand('copy'); toast('Link copied!', 'info'); }
    );
  });

  // ---- Result overlay ----
  function showResult() {
    waitOverlay.classList.add('hidden');
    board.classList.remove('hidden');
    const r = state.lastRoundResult;
    const card = $('resultCard');
    const you = state.you;
    const names = r ? r.names : [state.you_info.name, state.opp_info ? state.opp_info.name : 'Opp'];

    let html = '';
    if (state.gameOver) {
      const winnerName = names[state.winner];
      html += `<h2>Game Over</h2>`;
      html += `<div class="winner-name">🏆 ${winnerName} wins!</div>`;
    } else {
      html += `<h2>Round ${state.roundNumber} complete</h2>`;
      if (r && r.goneOut != null) html += `<p>${names[r.goneOut]} went out.</p>`;
    }

    if (r) {
      html += `<table class="result-table">
        <tr><th></th><th>${names[0]}${0 === you ? ' (you)' : ''}</th><th>${names[1]}${1 === you ? ' (you)' : ''}</th></tr>
        <tr><td>Run points</td><td>${r.runPoints[0]}</td><td>${r.runPoints[1]}</td></tr>
        <tr><td>Hand penalty</td><td>-${r.handPenalty[0]}</td><td>-${r.handPenalty[1]}</td></tr>
        <tr><td>Round net</td><td>${r.net[0]}</td><td>${r.net[1]}</td></tr>
        <tr><td><b>Total</b></td><td><b>${r.totals[0]}</b></td><td><b>${r.totals[1]}</b></td></tr>
      </table>`;
    }

    html += `<div id="resultActions"></div>`;
    card.innerHTML = html;
    const actions = card.querySelector('#resultActions');
    if (state.gameOver) {
      const b = document.createElement('button');
      b.className = 'btn btn-primary'; b.textContent = 'Play Again (new game)';
      b.addEventListener('click', () => socket.emit('newGame'));
      actions.appendChild(b);
    } else {
      const b = document.createElement('button');
      b.className = 'btn btn-primary'; b.textContent = 'Next Round';
      b.addEventListener('click', () => socket.emit('nextRound'));
      actions.appendChild(b);
    }
    resultOverlay.classList.remove('hidden');
  }

  // ---- Toast ----
  let toastTimer = null;
  function toast(msg, kind) {
    const t = $('toast');
    t.textContent = msg;
    t.className = 'toast' + (kind === 'info' ? ' info' : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.add('hidden'), 3200);
  }

  start();
})();
