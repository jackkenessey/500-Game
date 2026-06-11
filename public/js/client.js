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
  let pickupHandCache = [];        // hand cards chosen for a pickup run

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
    if (mode === 'pickup') hint.textContent = '— click the card to pick up (takes it + everything to its right)';
    else if (mode === 'rummy') hint.textContent = '— click cards that form a run, then confirm';
    else hint.textContent = state.discard.length ? '' : '(empty)';

    state.discard.forEach((c, i) => {
      const el = cardEl(c);
      if (mode === 'rummy' && rummySel.has(i)) el.classList.add('discard-selected');
      if ((mode === 'pickup' && state.yourTurn && state.phase === 'draw')) {
        el.addEventListener('click', () => doPickup(i));
      } else if (mode === 'rummy') {
        el.addEventListener('click', () => toggleRummy(i));
      }
      row.appendChild(el);
    });
  }

  function renderHand() {
    const hand = $('hand');
    hand.innerHTML = '';
    // Sort hand for readability: by suit then rank
    const order = { spades: 0, hearts: 1, clubs: 2, diamonds: 3 };
    const sorted = [...state.yourHand].sort((a, b) =>
      (order[a.suit] - order[b.suit]) || (a.rank - b.rank));
    sorted.forEach(c => {
      const el = cardEl(c);
      const k = key(c);
      if (selected.has(k)) el.classList.add('selected');
      el.addEventListener('click', () => {
        if (selected.has(k)) selected.delete(k); else selected.add(k);
        render();
      });
      hand.appendChild(el);
    });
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
    } else if (mode === 'pickup' || mode === 'add') {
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
        if (selected.size < 2) { toast('Select the hand cards that complete a run with the discard card first.', 'err'); }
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

  function doPickup(targetIndex) {
    socket.emit('pickupDiscard', { targetIndex, handCards: [...selected] });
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
