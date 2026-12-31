# ChessCraft — Play Chess vs AI

A modern chess.com-style chess website that runs entirely in your browser with no dependencies or build step.

## How to play
Open `index.html` in any modern browser (double-click works — no server required).

- **Move pieces** by clicking a piece then a highlighted square, or by dragging and dropping.
- Choose **New Game** to set AI difficulty (Beginner ~400, Casual ~900, Club ~1400, Expert ~1900), your color (White / Random / Black), and time control (Unlimited, 3+2, 5+3, 10 min, 15+10).
- Use **Flip**, **Hint**, **Undo**, **Sound**, and **Resign** in the sidebar.
- Click any move in the move list (or use the arrow buttons / keyboard arrow keys) to review the game.
- Settings: board theme (Green, Blue, Walnut, Marble), coordinates, evaluation bar, legal-move highlights, and sound effects.

## Features
- Full chess rules: castling, en passant, pawn promotion (with piece picker), check/checkmate, stalemate, threefold repetition, 50-move rule, insufficient material, and SAN notation.
- Built-in alpha-beta AI with quiescence search, transposition table, piece-square tables, and four difficulty levels.
- Live evaluation bar, captured pieces with material advantage, clocks with increment, legal move hints, last-move and check highlights, and synthesized sound effects.

## Files
| File | Purpose |
| --- | --- |
| `index.html` | Page layout and modals |
| `styles.css` | Chess.com-inspired dark UI and board themes |
| `engine.js` | Chess rules, evaluation, and AI search |
| `app.js` | Board interaction, clocks, move history, and UI state |
| `audio.js` | Web Audio sound effects |
| `pieces/*.svg` | Staunton chess piece artwork |
