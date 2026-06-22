// 500 Card Game - Express + Socket.io server. ALL game logic & validation lives here.
const path = require('path');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(path.join(__dirname, 'public')));

const PORT = process.env.PORT || 3000;

// ---------------------------------------------------------------------------
// Constants & helpers
// ---------------------------------------------------------------------------
const SUITS = ['hearts', 'diamonds', 'clubs', 'spades'];
const TARGET_SCORE = 500;
const RECONNECT_MS = 5 * 60 * 1000; // 5 minutes

const rooms = {}; // roomId -> room

function genId(len = 6) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let s = '';
  for (let i = 0; i < len; i++) s += chars[Math.floor(Math.random() * chars.length)];
  return s;
}

function cardKey(c) { return `${c.suit}_${c.rank}`; }

function makeDeck() {
  const deck = [];
  for (const suit of SUITS) {
    for (let rank = 2; rank <= 14; rank++) deck.push({ suit, rank });
  }
  return deck;
}

function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

// Points for a card held in hand at end of round (penalty)
function handPoints(card) {
  if (card.rank === 14) return 15;      // Ace always counts 15 against
  if (card.rank >= 10) return 10;       // 10, J, Q, K
  return 5;                             // 2-9
}

// Points for a card that has been laid in a run (seqValue tells ace low/high)
function runCardPoints(card) {
  if (card.rank === 14) return card.seqValue === 1 ? 5 : 15; // low ace=5, high/set ace=15
  if (card.rank >= 10) return 10;
  return 5;
}

// ---------------------------------------------------------------------------
// Run validation
// ---------------------------------------------------------------------------
// Returns { valid, type:'set'|'run', cards:[{suit,rank,seqValue}] } or { valid:false }
function validateRun(cards) {
  if (!Array.isArray(cards) || cards.length < 3) return { valid: false };

  // Reject duplicates (defensive)
  const keys = new Set(cards.map(cardKey));
  if (keys.size !== cards.length) return { valid: false };

  const ranks = new Set(cards.map(c => c.rank));

  // SET: all same rank, all distinct suits, 3 or 4 cards
  if (ranks.size === 1) {
    const suits = new Set(cards.map(c => c.suit));
    if (suits.size === cards.length && cards.length <= 4) {
      return { valid: true, type: 'set', cards: cards.map(c => ({ ...c, seqValue: null })) };
    }
    return { valid: false };
  }

  // SEQUENCE: all same suit, consecutive ranks, ace low or high (no wrap)
  const suits = new Set(cards.map(c => c.suit));
  if (suits.size !== 1) return { valid: false };

  const hasAce = cards.some(c => c.rank === 14);

  const tryVals = (aceVal) => {
    const vals = cards.map(c => (c.rank === 14 ? aceVal : c.rank));
    const sorted = [...vals].sort((a, b) => a - b);
    for (let i = 1; i < sorted.length; i++) {
      if (sorted[i] !== sorted[i - 1] + 1) return null; // gap or duplicate
    }
    return vals;
  };

  let assigned = null;
  if (hasAce) {
    assigned = tryVals(1) || tryVals(14); // prefer low if both work
  } else {
    assigned = tryVals(0);
  }
  if (!assigned) return { valid: false };

  const withVals = cards.map((c, i) => ({
    ...c,
    seqValue: c.rank === 14 ? assigned[i] : c.rank,
  }));
  return { valid: true, type: 'run', cards: withVals };
}

// Can `card` extend existing sequence run? Returns seqValue to assign, or null.
function extendSequenceValue(run, card) {
  if (card.suit !== run.cards[0].suit) return null;
  const values = run.cards.map(c => c.seqValue);
  const min = Math.min(...values);
  const max = Math.max(...values);
  if (card.rank === 14) {
    if (max === 13) return 14;       // ace high on top of King
    if (min === 2) return 1;         // ace low below the 2
    return null;
  }
  if (card.rank === max + 1 && max + 1 <= 13) return card.rank;       // extend high
  if (card.rank === min - 1 && min - 1 >= 2) return card.rank;        // extend low
  return null;
}

// ---------------------------------------------------------------------------
// Room / game lifecycle
// ---------------------------------------------------------------------------
function createRoom(roomId) {
  const room = {
    id: roomId,
    players: [],            // [{playerId,name,hand,score,connected,socketId,disconnectTimer}]
    deck: [],
    discard: [],
    runs: [],
    runCounter: 0,
    turn: 0,
    phase: 'draw',          // 'draw' | 'play'
    hasDrawn: false,
    started: false,
    roundOver: false,
    gameOver: false,
    winner: null,
    finalTurnsRemaining: null,
    roundNumber: 0,
    firstPlayer: 0,
    lastRoundResult: null,
    message: '',
  };
  rooms[roomId] = room;
  return room;
}

function dealRound(room) {
  room.deck = shuffle(makeDeck());
  for (const p of room.players) p.hand = [];
  for (let i = 0; i < 7; i++) {
    for (const p of room.players) p.hand.push(room.deck.pop());
  }
  room.discard = [room.deck.pop()];
  room.runs = [];
  room.runCounter = 0;
  room.phase = 'draw';
  room.hasDrawn = false;
  room.roundOver = false;
  room.finalTurnsRemaining = null;
  room.message = '';

  if (room.roundNumber === 0) {
    room.firstPlayer = Math.floor(Math.random() * 2); // random first round
  } else {
    room.firstPlayer = 1 - room.firstPlayer;          // alternate
  }
  room.roundNumber += 1;
  room.turn = room.firstPlayer;
  room.started = true;

  // If somehow deck empty at start, skip draw (not realistic with 7-card deal)
  if (room.deck.length === 0) { room.phase = 'play'; room.hasDrawn = true; }
}

function bothConnected(room) {
  return room.players.length === 2 && room.players.every(p => p.connected);
}

function endTurn(room) {
  if (room.finalTurnsRemaining != null) {
    room.finalTurnsRemaining -= 1;
    if (room.finalTurnsRemaining <= 0) { endRound(room, null); return; }
  }
  room.turn = 1 - room.turn;
  room.phase = 'draw';
  room.hasDrawn = false;
  if (room.deck.length === 0) {
    // No draw possible on this turn
    if (room.finalTurnsRemaining == null) room.finalTurnsRemaining = 1;
    room.phase = 'play';
    room.hasDrawn = true;
  }
}

function endRound(room, goneOutIdx) {
  // Score the runs (points to owners) + subtract hand penalties
  const runPts = [0, 0];
  for (const run of room.runs) {
    for (const c of run.cards) {
      runPts[c.owner] += runCardPoints(c);
    }
  }
  const handPen = [0, 0];
  room.players.forEach((p, i) => {
    for (const c of p.hand) handPen[i] += handPoints(c);
  });

  const net = [runPts[0] - handPen[0], runPts[1] - handPen[1]];
  room.players.forEach((p, i) => { p.score += net[i]; });

  room.lastRoundResult = {
    runPoints: runPts,
    handPenalty: handPen,
    net,
    totals: [room.players[0].score, room.players[1].score],
    goneOut: goneOutIdx,
    names: [room.players[0].name, room.players[1].name],
  };
  room.roundOver = true;
  room.phase = 'over';

  // Win check
  const reached = room.players.filter(p => p.score >= TARGET_SCORE);
  if (reached.length > 0) {
    room.gameOver = true;
    let winner = 0;
    if (room.players[1].score > room.players[0].score) winner = 1;
    else if (room.players[0].score === room.players[1].score) {
      winner = goneOutIdx != null ? goneOutIdx : 0; // tiebreak: who went out
    }
    room.winner = winner;
  }
}

// ---------------------------------------------------------------------------
// Build per-player view of state (hides opponent's hand)
// ---------------------------------------------------------------------------
function buildState(room, idx) {
  const me = room.players[idx];
  const opp = room.players[1 - idx];
  const roundPts = [0, 0];
  for (const run of room.runs) for (const c of run.cards) roundPts[c.owner] += runCardPoints(c);

  return {
    roomId: room.id,
    you: idx,
    started: room.started,
    paused: room.started && !room.gameOver && !bothConnected(room),
    phase: room.phase,
    hasDrawn: room.hasDrawn,
    turn: room.turn,
    yourTurn: room.turn === idx && room.started && !room.roundOver && !room.gameOver,
    deckCount: room.deck.length,
    discard: room.discard,
    runs: room.runs,
    you_info: { name: me ? me.name : '', score: me ? me.score : 0, handCount: me ? me.hand.length : 0 },
    opp_info: opp
      ? { name: opp.name, score: opp.score, handCount: opp.hand.length, connected: opp.connected }
      : null,
    yourHand: me ? me.hand : [],
    roundPoints: roundPts,
    finalTurns: room.finalTurnsRemaining,
    roundOver: room.roundOver,
    gameOver: room.gameOver,
    winner: room.winner,
    lastRoundResult: room.lastRoundResult,
    roundNumber: room.roundNumber,
    message: room.message,
  };
}

function broadcast(room) {
  for (let i = 0; i < room.players.length; i++) {
    const p = room.players[i];
    if (p && p.connected && p.socketId) {
      io.to(p.socketId).emit('state', buildState(room, i));
    }
  }
}

function sendError(socket, msg) { socket.emit('errorMsg', msg); }

// Find {room, idx, player} for a socket
function ctx(socket) {
  const d = socket.data || {};
  const room = rooms[d.roomId];
  if (!room) return null;
  const idx = room.players.findIndex(p => p && p.playerId === d.playerId);
  if (idx < 0) return null;
  return { room, idx, player: room.players[idx] };
}

// Remove cards (by key) from hand. Returns removed card objects, or null if any missing.
function takeFromHand(hand, keys) {
  const removed = [];
  for (const key of keys) {
    const i = hand.findIndex(c => cardKey(c) === key);
    if (i < 0) return null;
    removed.push(hand.splice(i, 1)[0]);
  }
  return removed;
}

function orderSequence(cards) {
  return [...cards].sort((a, b) => (a.seqValue ?? a.rank) - (b.seqValue ?? b.rank));
}

// ---------------------------------------------------------------------------
// Socket handling
// ---------------------------------------------------------------------------
io.on('connection', (socket) => {

  socket.on('join', ({ roomId, name, playerId }) => {
    roomId = (roomId || '').toUpperCase().trim();
    name = (name || 'Player').toString().slice(0, 20);
    if (!roomId) { sendError(socket, 'Missing room id'); return; }

    let room = rooms[roomId] || createRoom(roomId);

    // Reconnect attempt
    if (playerId) {
      const idx = room.players.findIndex(p => p && p.playerId === playerId);
      if (idx >= 0) {
        const p = room.players[idx];
        if (p.disconnectTimer) { clearTimeout(p.disconnectTimer); p.disconnectTimer = null; }
        p.connected = true;
        p.socketId = socket.id;
        if (name) p.name = name;
        socket.data = { roomId, playerId };
        socket.join(roomId);
        socket.emit('joined', { playerId, playerIndex: idx, roomId });
        room.message = `${p.name} reconnected.`;
        broadcast(room);
        return;
      }
    }

    // New player
    const activeCount = room.players.filter(p => p && (p.connected || p.disconnectTimer)).length;
    if (room.players.length >= 2 && activeCount >= 2) {
      sendError(socket, 'This room is full.');
      return;
    }

    const newId = genId(10);
    const player = {
      playerId: newId, name, hand: [], score: 0,
      connected: true, socketId: socket.id, disconnectTimer: null,
    };
    room.players.push(player);
    const idx = room.players.length - 1;
    socket.data = { roomId, playerId: newId };
    socket.join(roomId);
    socket.emit('joined', { playerId: newId, playerIndex: idx, roomId });

    if (room.players.length === 2 && !room.started) {
      dealRound(room);
      room.message = 'Game started!';
    }
    broadcast(room);
  });

  // --- Draw phase: draw from pile ---
  socket.on('drawFromPile', () => {
    const c = ctx(socket); if (!c) return;
    const { room, idx } = c;
    if (!guardTurn(socket, room, idx)) return;
    if (room.phase !== 'draw') { sendError(socket, 'You have already drawn.'); return; }
    if (room.deck.length === 0) { sendError(socket, 'Draw pile is empty.'); return; }

    const card = room.deck.pop();
    room.players[idx].hand.push(card);
    room.phase = 'play';
    room.hasDrawn = true;
    if (room.deck.length === 0 && room.finalTurnsRemaining == null) {
      room.finalTurnsRemaining = 2; // current player finishes + opponent's final turn
      room.message = 'Draw pile empty — final turns!';
    }
    broadcast(room);
  });

  // --- Draw phase: pick up from discard, must immediately form a run ---
  // Picking up a target card takes it plus every card discarded after it. The
  // run must include the target card and may be built from any combination of
  // the picked-up cards and cards already in the player's hand. Picked-up cards
  // not used in the run stay in the player's hand.
  socket.on('pickupDiscard', ({ targetIndex, runCards }) => {
    const c = ctx(socket); if (!c) return;
    const { room, idx, player } = c;
    if (!guardTurn(socket, room, idx)) return;
    if (room.phase !== 'draw') { sendError(socket, 'You have already drawn.'); return; }
    if (typeof targetIndex !== 'number' || targetIndex < 0 || targetIndex >= room.discard.length) {
      sendError(socket, 'Invalid discard selection.'); return;
    }
    runCards = Array.isArray(runCards) ? runCards : [];

    const target = room.discard[targetIndex];
    const targetK = cardKey(target);
    // Cards picked up from the discard: the target plus everything after it.
    const pickedUp = room.discard.slice(targetIndex);
    const pickedUpKeys = new Set(pickedUp.map(cardKey));

    // Resolve each requested run card to a picked-up card or a hand card.
    const runObjs = [];
    const usedKeys = new Set();
    for (const key of runCards) {
      if (usedKeys.has(key)) { sendError(socket, 'A card cannot be used twice in a run.'); return; }
      usedKeys.add(key);
      const card = pickedUp.find(x => cardKey(x) === key) || player.hand.find(x => cardKey(x) === key);
      if (!card) { sendError(socket, 'Run card is not available.'); return; }
      runObjs.push(card);
    }
    if (!usedKeys.has(targetK)) {
      sendError(socket, 'The run must include the card you picked up.'); return;
    }
    const result = validateRun(runObjs);
    if (!result.valid) { sendError(socket, 'Those cards do not form a valid run with the discard.'); return; }

    // Commit: pull the picked-up cards off the discard, remove the hand cards
    // used in the run, and keep the rest of the picked-up cards in hand.
    room.discard.splice(targetIndex);
    const handKeysUsed = runCards.filter(k => !pickedUpKeys.has(k));
    takeFromHand(player.hand, handKeysUsed);
    for (const card of pickedUp) {
      if (!usedKeys.has(cardKey(card))) player.hand.push(card);
    }

    const ordered = result.type === 'run' ? orderSequence(result.cards) : result.cards;
    room.runs.push({
      id: ++room.runCounter,
      type: result.type,
      cards: ordered.map(cc => ({ ...cc, owner: idx })),
    });

    room.phase = 'play';
    room.hasDrawn = true;
    room.message = `${player.name} picked up from the discard and laid a run.`;
    broadcast(room);
  });

  // --- Play phase: lay down a run from hand ---
  socket.on('layRun', ({ cards }) => {
    const c = ctx(socket); if (!c) return;
    const { room, idx, player } = c;
    if (!guardTurn(socket, room, idx)) return;
    if (room.phase !== 'play') { sendError(socket, 'Draw a card first.'); return; }
    cards = Array.isArray(cards) ? cards : [];

    const objs = [];
    for (const key of cards) {
      const card = player.hand.find(x => cardKey(x) === key);
      if (!card) { sendError(socket, 'Card not in your hand.'); return; }
      objs.push(card);
    }
    const result = validateRun(objs);
    if (!result.valid) { sendError(socket, 'Not a valid run.'); return; }
    if (player.hand.length - objs.length <= 0) {
      sendError(socket, 'You must keep at least one card to discard — cannot go out on a run.'); return;
    }

    takeFromHand(player.hand, cards);
    const ordered = result.type === 'run' ? orderSequence(result.cards) : result.cards;
    room.runs.push({
      id: ++room.runCounter,
      type: result.type,
      cards: ordered.map(cc => ({ ...cc, owner: idx })),
    });
    room.message = `${player.name} laid down a run.`;
    broadcast(room);
  });

  // --- Play phase: add card(s) to an existing run ---
  socket.on('addToRun', ({ runId, cards }) => {
    const c = ctx(socket); if (!c) return;
    const { room, idx, player } = c;
    if (!guardTurn(socket, room, idx)) return;
    if (room.phase !== 'play') { sendError(socket, 'Draw a card first.'); return; }
    cards = Array.isArray(cards) ? cards : [];

    const run = room.runs.find(r => r.id === runId);
    if (!run) { sendError(socket, 'Run not found.'); return; }

    const objs = [];
    for (const key of cards) {
      const card = player.hand.find(x => cardKey(x) === key);
      if (!card) { sendError(socket, 'Card not in your hand.'); return; }
      objs.push(card);
    }
    if (objs.length === 0) { sendError(socket, 'Select card(s) to add.'); return; }
    if (player.hand.length - objs.length <= 0) {
      sendError(socket, 'You must keep at least one card to discard.'); return;
    }

    // Work on a clone so we can validate fully before committing
    const clone = { type: run.type, cards: run.cards.map(x => ({ ...x })) };
    const pending = objs.map(x => ({ ...x }));

    if (clone.type === 'set') {
      const present = new Set(clone.cards.map(x => x.suit));
      const rank = clone.cards[0].rank;
      for (const card of pending) {
        if (card.rank !== rank || present.has(card.suit) || clone.cards.length >= 4) {
          sendError(socket, 'Card cannot be added to that set.'); return;
        }
        present.add(card.suit);
        clone.cards.push({ ...card, seqValue: null, owner: idx });
      }
    } else {
      // sequence: place cards one at a time at either end
      const remaining = [...pending];
      let progress = true;
      while (remaining.length && progress) {
        progress = false;
        for (let i = 0; i < remaining.length; i++) {
          const sv = extendSequenceValue(clone, remaining[i]);
          if (sv != null) {
            clone.cards.push({ ...remaining[i], seqValue: sv, owner: idx });
            clone.cards = orderSequence(clone.cards);
            remaining.splice(i, 1);
            progress = true;
            break;
          }
        }
      }
      if (remaining.length) { sendError(socket, 'Card(s) cannot extend that run.'); return; }
    }

    // Commit
    takeFromHand(player.hand, cards);
    run.cards = clone.type === 'set' ? clone.cards : orderSequence(clone.cards);
    room.message = `${player.name} added to a run.`;
    broadcast(room);
  });

  // --- Play phase: discard exactly one card, ends turn (or go out) ---
  socket.on('discard', ({ card }) => {
    const c = ctx(socket); if (!c) return;
    const { room, idx, player } = c;
    if (!guardTurn(socket, room, idx)) return;
    if (room.phase !== 'play') { sendError(socket, 'Draw a card first.'); return; }

    const i = player.hand.findIndex(x => cardKey(x) === card);
    if (i < 0) { sendError(socket, 'Card not in your hand.'); return; }

    const discarded = player.hand.splice(i, 1)[0];
    room.discard.push(discarded);

    if (player.hand.length === 0) {
      room.message = `${player.name} went out!`;
      endRound(room, idx);
    } else {
      room.message = `${player.name} discarded.`;
      endTurn(room);
    }
    broadcast(room);
  });

  // --- Rummy: either player, anytime. Lay a run made from discard-pile cards. ---
  socket.on('rummy', ({ indices }) => {
    const c = ctx(socket); if (!c) return;
    const { room, idx, player } = c;
    if (!room.started || room.roundOver || room.gameOver) return;
    if (!bothConnected(room)) { sendError(socket, 'Game is paused.'); return; }
    indices = Array.isArray(indices) ? indices : [];
    if (indices.length < 3) { sendError(socket, 'Select at least 3 discard cards for Rummy.'); return; }

    const uniq = [...new Set(indices)];
    if (uniq.some(n => typeof n !== 'number' || n < 0 || n >= room.discard.length)) {
      sendError(socket, 'Invalid Rummy selection.'); return;
    }
    const chosen = uniq.map(n => room.discard[n]);
    const result = validateRun(chosen);
    if (!result.valid) { sendError(socket, 'Those discard cards do not form a valid run.'); return; }

    // Remove from discard (descending so indices stay valid)
    [...uniq].sort((a, b) => b - a).forEach(n => room.discard.splice(n, 1));

    const ordered = result.type === 'run' ? orderSequence(result.cards) : result.cards;
    room.runs.push({
      id: ++room.runCounter,
      type: result.type,
      cards: ordered.map(cc => ({ ...cc, owner: idx })),
    });
    room.message = `${player.name} called RUMMY!`;
    broadcast(room);
  });

  // --- Next round (either player) ---
  socket.on('nextRound', () => {
    const c = ctx(socket); if (!c) return;
    const { room } = c;
    if (!room.roundOver || room.gameOver) return;
    if (!bothConnected(room)) { sendError(socket, 'Waiting for both players.'); return; }
    dealRound(room);
    room.message = `Round ${room.roundNumber} — deal!`;
    broadcast(room);
  });

  // --- New game after game over (resets scores) ---
  socket.on('newGame', () => {
    const c = ctx(socket); if (!c) return;
    const { room } = c;
    if (!room.gameOver) return;
    if (!bothConnected(room)) { sendError(socket, 'Waiting for both players.'); return; }
    room.players.forEach(p => { p.score = 0; });
    room.roundNumber = 0;
    room.gameOver = false;
    room.winner = null;
    room.lastRoundResult = null;
    dealRound(room);
    room.message = 'New game!';
    broadcast(room);
  });

  socket.on('disconnect', () => {
    const d = socket.data || {};
    const room = rooms[d.roomId];
    if (!room) return;
    const p = room.players.find(x => x && x.playerId === d.playerId);
    if (!p) return;
    p.connected = false;
    p.socketId = null;
    room.message = `${p.name} disconnected — waiting for reconnection...`;
    broadcast(room);
    // Allow reconnect within window, else drop the room/player
    p.disconnectTimer = setTimeout(() => {
      p.disconnectTimer = null;
      // If nobody reconnected, clean up the room entirely
      const anyConnected = room.players.some(x => x && x.connected);
      if (!anyConnected) { delete rooms[room.id]; }
    }, RECONNECT_MS);
  });
});

function guardTurn(socket, room, idx) {
  if (!room.started) { sendError(socket, 'Game has not started.'); return false; }
  if (room.gameOver || room.roundOver) { sendError(socket, 'Round is over.'); return false; }
  if (!bothConnected(room)) { sendError(socket, 'Game is paused (opponent disconnected).'); return false; }
  if (room.turn !== idx) { sendError(socket, "It is not your turn."); return false; }
  return true;
}

server.listen(PORT, () => {
  console.log(`500 game server running on http://localhost:${PORT}`);
});
