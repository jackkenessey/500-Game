# 500 Card Game - Online Multiplayer

Build a real-time 2-player online card game called "500" (a rummy variant). Players connect by sharing a link. Deploy-ready for Railway.

## Tech Stack

- **Backend**: Node.js, Express, Socket.io
- **Frontend**: Vanilla HTML/CSS/JS (served by Express, no build step)
- **State**: All game state lives on the server (prevents cheating, keeps hands hidden)
- **Deployment**: Single app, Railway-ready (include a `Procfile` or use `npm start`)

## Project Structure

```
500-game/
  package.json
  server.js          # Express + Socket.io server, all game logic
  public/
    index.html        # Landing page (create/join game)
    game.html         # Game board
    css/
      style.css       # All styles
    js/
      client.js       # Socket.io client, UI rendering, card interactions
```

## Room & Connection System

- When a player clicks "Create Game", the server generates a unique room ID and redirects to `/game.html?room=ROOM_ID`
- The player shares that full URL with their opponent
- The opponent opens the link and joins the same room
- Each player enters a display name on join
- Game starts automatically when 2 players are in the room
- If a player disconnects, pause the game and show a "waiting for reconnection" message. Allow reconnecting to the same room within 5 minutes.

## Card Representation

- Standard 52-card deck, no jokers
- Each card: `{ suit: 'hearts'|'diamonds'|'clubs'|'spades', rank: 2-14 }` where 11=Jack, 12=Queen, 13=King, 14=Ace
- Display cards with suit symbols and colors (red for hearts/diamonds, black for clubs/spades)
- Cards should look like actual playing cards: white rounded rectangles with rank in corners and suit symbol in center

## Game Flow Per Round

1. Shuffle deck
2. Deal 7 cards to each player
3. Place remaining cards face-down as the draw pile
4. Flip top card of draw pile to start the discard pile
5. Randomly select who goes first (alternates each round after that)
6. Players take turns until someone "goes out" or the draw pile is empty

## Turn Structure

A player's turn has two phases:

### Phase 1: Draw
The player MUST do exactly one of these:
- **Draw from draw pile**: Take the top card (always allowed)
- **Pick up from discard pile**: Pick up a card from the discard pile AND all cards that were discarded after it. This is ONLY allowed if the player can immediately form a valid run using that card with cards from their hand. The run must be laid down immediately.

### Phase 2: Play & Discard
After drawing, the player may:
- Lay down any number of valid runs from their hand (optional, except runs formed from discard pile pickup which are mandatory)
- Add cards from their hand onto any existing runs on the table (theirs or opponent's). Cards played onto the opponent's runs score for the player who played them.
- **Discard exactly one card** to the discard pile to end their turn

### Going Out
- A player "goes out" when they discard their last card
- A player CANNOT go out by playing a run. They must have at least one card remaining to discard.
- The round ends when a player goes out

## Runs (Melds)

Two types of valid runs:

1. **Sequential run**: 3+ cards of the same suit in consecutive order (e.g., 2-3-4 of hearts)
2. **Set run**: 3+ cards of the same rank but different suits (e.g., King of hearts, King of clubs, King of spades). For a set of 4, all four suits.

### Ace Rules
- Aces can be LOW (A-2-3 of same suit) or HIGH (Q-K-A of same suit)
- Aces can also form a set with other aces (3 or 4 aces of different suits)
- Ace wrapping (K-A-2) is NOT allowed

### Building on Runs
- Once a run is on the table, either player can add cards to extend it on their turn
- Cards added to any run (even the opponent's) score for the player who added them
- Track which cards belong to which player for scoring

## Discard Pile

- The discard pile is displayed as a visible row of all cards (not stacked), so both players can see every card in it
- When picking up from the discard pile, the player picks a target card plus ALL cards discarded after it (everything to the right of the target card)
- The target card must be immediately used in a valid run

## Rummy Rule

- If a player discards a card that could complete a run visible in the discard pile, either player can call "Rummy"
- **Add a "Rummy!" button** that is always visible during the game
- When Rummy is called: the player takes the run-forming cards from the discard pile and lays them down as a scored run
- Calling Rummy does NOT count as a turn and does not penalize the caller
- The game continues with whoever's turn it was

## Draw Pile Empty

When the draw pile runs out:
- Each player gets ONE final turn
- On this final turn they can: lay down runs, add to existing runs, and pick up from the discard pile if valid
- After both players take their final turn, the round ends
- Cards remaining in hand are counted against the player

## Scoring

### Card Point Values
- Cards 2-9: **5 points** each
- Cards 10, Jack, Queen, King: **10 points** each
- Ace used in A-2-3 run: **5 points**
- Ace used in Q-K-A run or in an ace set: **15 points**
- Ace held in hand at end of round: **-15 points** (always counts as 15 against you)

### Round Scoring
- Add up points from all cards you played in runs (including cards you added to opponent's runs)
- Subtract points for all cards remaining in your hand
- Net score for the round can be negative
- Running total carries across rounds

### Winning
- First player to reach **500 points or above** wins the game
- Show a victory screen with final scores

## UI Layout

### Game Board (game.html)
From top to bottom:
1. **Opponent's area**: Show opponent's card count (face-down cards), opponent's name, opponent's score
2. **Table area**: Runs laid down by both players, clearly labeled who played which cards. Group runs visually. Show cards added by each player in their color/side.
3. **Discard pile**: Horizontal scrollable row showing all discarded cards
4. **Draw pile**: Face-down card stack with card count
5. **Your hand**: Your cards, fanned out, selectable by clicking
6. **Action buttons**: "Draw from Pile", "Pick Up from Discard", "Lay Down Run", "Add to Run", "Discard", "Rummy!"
7. **Score display**: Both players' running totals and current round points
8. **Turn indicator**: Clear display of whose turn it is

### Interactions
- Click cards in hand to select/deselect them (highlight selected cards)
- "Lay Down Run" validates and plays selected cards as a run
- "Add to Run" lets you click a run on the table to add selected card(s) to it
- "Pick Up from Discard" lets you click a card in the discard pile to pick it up (plus everything after it)
- "Discard" plays the single selected card to the discard pile
- Disable buttons that aren't valid for the current phase of the turn
- Show clear error messages for invalid moves

### Visual Style
- Dark green felt background (like a card table)
- Clean white cards with red/black suit colors
- Subtle animations for card movement
- Mobile-friendly (responsive layout)
- Clear typography for scores and messages

## Server-Side Validation

ALL game logic must be validated server-side. The client sends intended actions, the server validates and updates state. Never trust the client.

Key validations:
- Player can only act on their turn
- Draw phase must happen before play/discard phase
- Runs must be valid (correct sequences or sets)
- Discard pile pickup requires an immediate valid run
- Player must discard exactly one card to end turn
- Cannot go out on a run (must discard last card)
- Rummy calls must reference valid run-forming cards in the discard pile

## Getting Started

After scaffolding:
1. `npm install`
2. `npm start` (runs on port 3000)
3. Open `http://localhost:3000` in two browser tabs to test locally
4. For Railway: just push to GitHub and connect the repo. Set the start command to `node server.js`.
