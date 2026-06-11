# 500 — Online Multiplayer Card Game

A real-time, 2-player game of **500** (a rummy variant). All game state and rules
validation live on the server, so hands stay hidden and the client can't cheat.

## Run locally

```bash
npm install
npm start          # serves on http://localhost:3000
```

Open `http://localhost:3000` in two browser tabs (or two devices). Click **Create
Game** in one, copy the link/room code into the other, enter names, and play.

## Deploy to Railway

1. Push this repo to GitHub.
2. Create a Railway project from the repo.
3. Start command: `node server.js` (also covered by the included `Procfile`).
   Railway sets `PORT` automatically — the server reads `process.env.PORT`.

## How the code is organized

```
server.js            Express + Socket.io server. ALL game logic & validation:
                     deck/deal, runs (sequence & set), ace high/low rules,
                     discard pickup, rummy, scoring, reconnection.
public/
  index.html         Landing page (create / join)
  game.html          Game board
  css/style.css      All styles (felt table, playing cards, responsive)
  js/client.js       Socket.io client, rendering, card selection & actions
```

## Rules implemented

- 52-card deck, deal 7 each, draw + discard piles.
- **Draw phase:** draw from pile, **or** pick up from the discard pile (the target
  card plus everything discarded after it) — only if the target immediately forms
  a valid run laid down at once.
- **Play phase:** lay down runs, add cards to any run on the table (you score for
  cards you add, even onto the opponent's runs), then discard exactly one card.
- **Runs:** sequential (3+ same suit, consecutive) or sets (3-4 same rank, distinct
  suits). Aces low (A-2-3 = 5 pts) or high (Q-K-A = 15 pts); **no wrap** (K-A-2).
- **Going out:** discard your last card. You can't go out by laying a run.
- **Rummy!** button (always available): claim a run formed from cards in the
  discard pile; doesn't use your turn.
- **Draw pile empty:** each player gets one final turn, then the round is scored.
- **Scoring:** run points minus held-card penalties; aces held = −15. First to
  **500+** wins.
- **Disconnects:** game pauses and allows reconnecting to the same room for 5 min.
```
