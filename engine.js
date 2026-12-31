/* ============================================================
   ChessCraft Engine
   Complete chess rules + negamax/alpha-beta AI with quiescence.
   Board index: row * 8 + file, row 0 = rank 8, file 0 = 'a'
   Pieces: 1..6 = white P,N,B,R,Q,K ; -1..-6 = black
   ============================================================ */
(function (global) {
  'use strict';

  const EMPTY = 0, PAWN = 1, KNIGHT = 2, BISHOP = 3, ROOK = 4, QUEEN = 5, KING = 6;
  const WHITE = 1, BLACK = -1;
  const FLAG = {
    NORMAL: 1, CAPTURE: 2, DOUBLE: 4, EP: 8,
    KCASTLE: 16, QCASTLE: 32, PROMO: 64
  };
  const CASTLE = { WK: 1, WQ: 2, BK: 4, BQ: 8 };
  const FILES = 'abcdefgh';
  const PIECE_LETTER = ' PNBRQK';

  const N_DIRS = [[-2, -1], [-2, 1], [-1, -2], [-1, 2], [1, -2], [1, 2], [2, -1], [2, 1]];
  const K_DIRS = [[-1, -1], [-1, 0], [-1, 1], [0, -1], [0, 1], [1, -1], [1, 0], [1, 1]];
  const B_DIRS = [[-1, -1], [-1, 1], [1, -1], [1, 1]];
  const R_DIRS = [[-1, 0], [1, 0], [0, -1], [0, 1]];

  const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

  function sqName(sq) { return FILES[sq & 7] + (8 - (sq >> 3)); }
  function nameToSq(s) {
    const f = FILES.indexOf(s[0]);
    const r = 8 - parseInt(s[1], 10);
    return f < 0 || r < 0 || r > 7 ? -1 : r * 8 + f;
  }
  function colorOf(p) { return p > 0 ? WHITE : p < 0 ? BLACK : 0; }
  function typeOf(p) { return p < 0 ? -p : p; }
  function pieceChar(p) {
    const c = PIECE_LETTER[p < 0 ? -p : p];
    return p > 0 ? c : c.toLowerCase();
  }
  function charToPiece(c) {
    const t = PIECE_LETTER.indexOf(c.toUpperCase());
    return t <= 0 ? EMPTY : (c === c.toUpperCase() ? t : -t);
  }
  function onBoard(r, f) { return r >= 0 && r < 8 && f >= 0 && f < 8; }

  /* ---------------- Zobrist hashing ---------------- */
  let seed = 0x9e3779b9;
  function rand32() {
    seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;
    return seed >>> 0;
  }
  const Z_PIECE = [[], []];
  for (let c = 0; c < 2; c++) {
    for (let i = 0; i < 6 * 64; i++) {
      Z_PIECE[c].push([rand32(), rand32()]); // index = (type - 1) * 64 + sq
    }
  }
  function zPiece(sq, p) {
    if (!p) return ZERO_Z;
    return Z_PIECE[p > 0 ? 0 : 1][(typeOf(p) - 1) * 64 + sq];
  }
  const ZERO_Z = [0, 0];
  const Z_TURN = [rand32(), rand32()];
  const Z_CASTLE = [];
  for (let i = 0; i < 16; i++) Z_CASTLE.push([rand32(), rand32()]);
  const Z_EP = [];
  for (let i = 0; i < 8; i++) Z_EP.push([rand32(), rand32()]);

  function keyFromHashes(a, b) { return a + ':' + b; }

  /* ---------------- Position / Game ---------------- */
  class Game {
    constructor(fen) {
      this.history = [];       // { move, san, fen, captured }
      this.posCount = new Map();
      this.load(fen || START_FEN);
    }

    load(fen) {
      this.board = new Int8Array(64);
      const parts = fen.trim().split(/\s+/);
      const rows = parts[0].split('/');
      for (let r = 0; r < 8; r++) {
        let f = 0;
        for (const ch of rows[r]) {
          if (ch >= '1' && ch <= '8') f += parseInt(ch, 10);
          else this.board[r * 8 + f++] = charToPiece(ch);
        }
      }
      this.turn = parts[1] === 'b' ? BLACK : WHITE;
      this.castling = 0;
      if (parts[2] && parts[2] !== '-') {
        if (parts[2].includes('K')) this.castling |= CASTLE.WK;
        if (parts[2].includes('Q')) this.castling |= CASTLE.WQ;
        if (parts[2].includes('k')) this.castling |= CASTLE.BK;
        if (parts[2].includes('q')) this.castling |= CASTLE.BQ;
      }
      this.ep = parts[3] && parts[3] !== '-' ? nameToSq(parts[3]) : -1;
      this.halfmove = parseInt(parts[4] || '0', 10);
      this.fullmove = parseInt(parts[5] || '1', 10);
      this.history = [];
      this.computeHash();
      this.posCount = new Map();
      this.addPosCount();
      return this;
    }

    clone() {
      const g = new Game(this.fen());
      g.history = this.history.slice();
      g.posCount = new Map(this.posCount);
      return g;
    }

    fen() {
      let rows = [];
      for (let r = 0; r < 8; r++) {
        let s = '', empty = 0;
        for (let f = 0; f < 8; f++) {
          const p = this.board[r * 8 + f];
          if (!p) empty++;
          else { if (empty) { s += empty; empty = 0; } s += pieceChar(p); }
        }
        if (empty) s += empty;
        rows.push(s);
      }
      let cr = '';
      if (this.castling & CASTLE.WK) cr += 'K';
      if (this.castling & CASTLE.WQ) cr += 'Q';
      if (this.castling & CASTLE.BK) cr += 'k';
      if (this.castling & CASTLE.BQ) cr += 'q';
      return rows.join('/') + ' ' + (this.turn === WHITE ? 'w' : 'b') + ' ' +
        (cr || '-') + ' ' + (this.ep >= 0 ? sqName(this.ep) : '-') + ' ' +
        this.halfmove + ' ' + this.fullmove;
    }

    posKey() {
      let s = '';
      for (let i = 0; i < 64; i++) s += pieceChar(this.board[i]) || '.';
      return s + (this.turn === WHITE ? 'w' : 'b') + this.castling +
        (this.ep >= 0 ? this.ep : 'x');
    }

    computeHash() {
      let a = 0, b = 0;
      for (let i = 0; i < 64; i++) {
        const p = this.board[i];
        if (p) {
          const z = zPiece(i, p);
          a ^= z[0]; b ^= z[1];
        }
      }
      if (this.turn === BLACK) { a ^= Z_TURN[0]; b ^= Z_TURN[1]; }
      if (this.castling) {
        const z = Z_CASTLE[this.castling];
        a ^= z[0]; b ^= z[1];
      }
      if (this.ep >= 0) {
        const z = Z_EP[this.ep & 7];
        a ^= z[0]; b ^= z[1];
      }
      this.hashA = a; this.hashB = b;
    }

    addPosCount() {
      const k = this.posKey();
      this.posCount.set(k, (this.posCount.get(k) || 0) + 1);
    }

    kingSquare(color) {
      const target = color * KING;
      for (let i = 0; i < 64; i++) if (this.board[i] === target) return i;
      return -1;
    }

    isAttacked(sq, byColor) {
      const b = this.board;
      const r = sq >> 3, f = sq & 7;

      // Pawn attacks
      const pawn = byColor * PAWN;
      const pawnRow = r + byColor; // row from which an enemy pawn would attack sq
      if (pawnRow >= 0 && pawnRow < 8) {
        if (f > 0 && b[pawnRow * 8 + f - 1] === pawn) return true;
        if (f < 7 && b[pawnRow * 8 + f + 1] === pawn) return true;
      }

      // Knight attacks
      const knight = byColor * KNIGHT;
      for (let i = 0; i < 8; i++) {
        const nr = r + N_DIRS[i][0], nf = f + N_DIRS[i][1];
        if (onBoard(nr, nf) && b[nr * 8 + nf] === knight) return true;
      }

      // King attacks
      const king = byColor * KING;
      for (let i = 0; i < 8; i++) {
        const nr = r + K_DIRS[i][0], nf = f + K_DIRS[i][1];
        if (onBoard(nr, nf) && b[nr * 8 + nf] === king) return true;
      }

      // Diagonal sliders
      const bishop = byColor * BISHOP, queen = byColor * QUEEN;
      for (let i = 0; i < 4; i++) {
        let nr = r + B_DIRS[i][0], nf = f + B_DIRS[i][1];
        while (onBoard(nr, nf)) {
          const p = b[nr * 8 + nf];
          if (p) {
            if (p === bishop || p === queen) return true;
            break;
          }
          nr += B_DIRS[i][0]; nf += B_DIRS[i][1];
        }
      }

      // Orthogonal sliders
      const rook = byColor * ROOK;
      for (let i = 0; i < 4; i++) {
        let nr = r + R_DIRS[i][0], nf = f + R_DIRS[i][1];
        while (onBoard(nr, nf)) {
          const p = b[nr * 8 + nf];
          if (p) {
            if (p === rook || p === queen) return true;
            break;
          }
          nr += R_DIRS[i][0]; nf += R_DIRS[i][1];
        }
      }
      return false;
    }

    isCheck(color = this.turn) {
      const k = this.kingSquare(color);
      return k >= 0 && this.isAttacked(k, -color);
    }

    pseudoMoves(color = this.turn, capturesOnly = false) {
      const b = this.board, moves = [];
      const push = (from, to, flags, promo = 0) => moves.push({
        from, to, piece: b[from], captured: b[to], flags, promotion: promo
      });

      for (let from = 0; from < 64; from++) {
        const p = b[from];
        if (colorOf(p) !== color) continue;
        const t = typeOf(p);
        const r = from >> 3, f = from & 7;

        if (t === PAWN) {
          const step = -color * 8;
          const one = from + step;
          const promoRow = color === WHITE ? 0 : 7;
          const startRow = color === WHITE ? 6 : 1;
          if (one >= 0 && one < 64 && b[one] === EMPTY) {
            if (!capturesOnly) {
              if ((one >> 3) === promoRow) {
                for (const q of [QUEEN, ROOK, BISHOP, KNIGHT]) push(from, one, FLAG.PROMO, q * color);
              } else push(from, one, FLAG.NORMAL);
              if (r === startRow) {
                const two = from + 2 * step;
                if (b[two] === EMPTY) push(from, two, FLAG.DOUBLE);
              }
            }
          }
          // diagonal captures
          for (const df of [-1, 1]) {
            const nf = f + df;
            if (nf < 0 || nf > 7) continue;
            const to = (r - color) * 8 + nf;
            if (to < 0 || to > 63) continue;
            const target = b[to];
            if (colorOf(target) === -color) {
              if ((to >> 3) === promoRow) {
                for (const q of [QUEEN, ROOK, BISHOP, KNIGHT])
                  push(from, to, FLAG.CAPTURE | FLAG.PROMO, q * color);
              } else push(from, to, FLAG.CAPTURE);
            } else if (to === this.ep) {
              push(from, to, FLAG.CAPTURE | FLAG.EP);
            }
          }
        } else if (t === KNIGHT || t === KING) {
          const dirs = t === KNIGHT ? N_DIRS : K_DIRS;
          for (let i = 0; i < dirs.length; i++) {
            const nr = r + dirs[i][0], nf = f + dirs[i][1];
            if (!onBoard(nr, nf)) continue;
            const to = nr * 8 + nf, target = b[to];
            if (colorOf(target) === color) continue;
            if (target) push(from, to, FLAG.CAPTURE);
            else if (!capturesOnly) push(from, to, FLAG.NORMAL);
          }
        } else {
          const dirs = t === BISHOP ? B_DIRS : t === ROOK ? R_DIRS : B_DIRS.concat(R_DIRS);
          for (let i = 0; i < dirs.length; i++) {
            let nr = r + dirs[i][0], nf = f + dirs[i][1];
            while (onBoard(nr, nf)) {
              const to = nr * 8 + nf, target = b[to];
              if (!target) {
                if (!capturesOnly) push(from, to, FLAG.NORMAL);
              } else {
                if (colorOf(target) === -color) push(from, to, FLAG.CAPTURE);
                break;
              }
              nr += dirs[i][0]; nf += dirs[i][1];
            }
          }
        }
      }

      // Castling
      if (!capturesOnly) {
        const homeRow = color === WHITE ? 7 : 0;
        const kingSq = homeRow * 8 + 4;
        const kMask = color === WHITE ? CASTLE.WK : CASTLE.BK;
        const qMask = color === WHITE ? CASTLE.WQ : CASTLE.BQ;
        if (b[kingSq] === color * KING && !this.isAttacked(kingSq, -color)) {
          if ((this.castling & kMask) && b[homeRow * 8 + 5] === EMPTY &&
              b[homeRow * 8 + 6] === EMPTY &&
              !this.isAttacked(homeRow * 8 + 5, -color) &&
              !this.isAttacked(homeRow * 8 + 6, -color)) {
            push(kingSq, homeRow * 8 + 6, FLAG.KCASTLE);
          }
          if ((this.castling & qMask) && b[homeRow * 8 + 3] === EMPTY &&
              b[homeRow * 8 + 2] === EMPTY && b[homeRow * 8 + 1] === EMPTY &&
              !this.isAttacked(homeRow * 8 + 3, -color) &&
              !this.isAttacked(homeRow * 8 + 2, -color)) {
            push(kingSq, homeRow * 8 + 2, FLAG.QCASTLE);
          }
        }
      }
      return moves;
    }

    makeMove(m) {
      const b = this.board, c = this.turn;
      const undo = {
        move: m, castling: this.castling, ep: this.ep,
        halfmove: this.halfmove, fullmove: this.fullmove,
        hashA: this.hashA, hashB: this.hashB, captured: m.captured
      };

      // XOR out old hash pieces
      let xA = this.hashA, xB = this.hashB;
      const xorPiece = (sq, p) => {
        const z = zPiece(sq, p);
        xA ^= z[0]; xB ^= z[1];
      };
      xorPiece(m.from, b[m.from]);
      if (m.flags & FLAG.EP) {
        const capSq = m.to + c * 8;
        xorPiece(capSq, b[capSq]);
        b[capSq] = EMPTY;
      } else if (b[m.to]) {
        xorPiece(m.to, b[m.to]);
      }
      if (m.flags & (FLAG.KCASTLE | FLAG.QCASTLE)) {
        const row = c === WHITE ? 7 : 0;
        const rookFrom = (m.flags & FLAG.KCASTLE) ? row * 8 + 7 : row * 8;
        const rookTo = (m.flags & FLAG.KCASTLE) ? row * 8 + 5 : row * 8 + 3;
        xorPiece(rookFrom, b[rookFrom]);
        if (b[rookTo]) xorPiece(rookTo, b[rookTo]);
        b[rookTo] = b[rookFrom];
        b[rookFrom] = EMPTY;
      }

      b[m.to] = (m.flags & FLAG.PROMO) ? m.promotion : b[m.from];
      b[m.from] = EMPTY;
      xorPiece(m.to, b[m.to]);
      xA ^= Z_TURN[0]; xB ^= Z_TURN[1];

      // Castling rights update
      if (typeOf(b[m.to]) === KING) {
        this.castling &= (c === WHITE ? ~(CASTLE.WK | CASTLE.WQ) : ~(CASTLE.BK | CASTLE.BQ));
      }
      if (m.from === 63 || m.to === 63) this.castling &= ~CASTLE.WK;
      if (m.from === 56 || m.to === 56) this.castling &= ~CASTLE.WQ;
      if (m.from === 7 || m.to === 7) this.castling &= ~CASTLE.BK;
      if (m.from === 0 || m.to === 0) this.castling &= ~CASTLE.BQ;
      if (this.ep >= 0) { xA ^= Z_EP[this.ep & 7][0]; xB ^= Z_EP[this.ep & 7][1]; }
      this.ep = (m.flags & FLAG.DOUBLE) ? (m.from + m.to) / 2 : -1;
      if (this.ep >= 0) { xA ^= Z_EP[this.ep & 7][0]; xB ^= Z_EP[this.ep & 7][1]; }
      if (this.castling !== undo.castling) {
        xA ^= Z_CASTLE[undo.castling][0]; xB ^= Z_CASTLE[undo.castling][1];
        xA ^= Z_CASTLE[this.castling][0]; xB ^= Z_CASTLE[this.castling][1];
      }
      this.hashA = xA; this.hashB = xB;

      this.halfmove = (typeOf(b[m.to]) === PAWN || m.captured) ? 0 : this.halfmove + 1;
      if (c === BLACK) this.fullmove++;
      this.turn = -c;
      this.addPosCount();
      undo.posKey = this.posKey();
      return undo;
    }

    unmakeMove(undo) {
      const b = this.board, m = undo.move, c = -this.turn;
      this.turn = c;
      this.castling = undo.castling;
      this.ep = undo.ep;
      this.halfmove = undo.halfmove;
      this.fullmove = undo.fullmove;
      this.hashA = undo.hashA;
      this.hashB = undo.hashB;

      b[m.from] = (m.flags & FLAG.PROMO) ? c * PAWN : b[m.to];
      b[m.to] = EMPTY;
      if (m.flags & FLAG.EP) {
        b[m.to + c * 8] = -c * PAWN;
      } else if (m.captured) {
        b[m.to] = m.captured;
      }
      if (m.flags & (FLAG.KCASTLE | FLAG.QCASTLE)) {
        const row = c === WHITE ? 7 : 0;
        const rookFrom = (m.flags & FLAG.KCASTLE) ? row * 8 + 5 : row * 8 + 3;
        const rookTo = (m.flags & FLAG.KCASTLE) ? row * 8 + 7 : row * 8;
        b[rookTo] = b[rookFrom];
        b[rookFrom] = EMPTY;
      }
      const k = undo.posKey || this.posKey();
      const n = this.posCount.get(k) || 1;
      if (n <= 1) this.posCount.delete(k); else this.posCount.set(k, n - 1);
    }

    legalMoves(color = this.turn, capturesOnly = false) {
      const moves = this.pseudoMoves(color, capturesOnly);
      const legal = [];
      for (let i = 0; i < moves.length; i++) {
        const m = moves[i];
        const u = this.makeMove(m);
        if (!this.isAttacked(this.kingSquare(color), -color)) legal.push(m);
        this.unmakeMove(u);
      }
      return legal;
    }

    // Override makeMove to store last undo for legalMoves filtering
    _make(m) { return this.makeMove(m); }
    move(m) {
      const undo = this.makeMove(m);
      const san = this.sanOf(m, undo);
      this.history.push({ move: m, san, fen: this.fen(), captured: undo.captured, undo });
      return san;
    }
    undo() {
      if (!this.history.length) return null;
      const rec = this.history.pop();
      this.unmakeMove(rec.undo);
      return rec;
    }

    sanOf(m, undo) {
      const c = -this.turn; // side that made the move (turn already flipped)
      let s;
      const t = typeOf(m.piece);
      if (m.flags & FLAG.KCASTLE) s = 'O-O';
      else if (m.flags & FLAG.QCASTLE) s = 'O-O-O';
      else {
        if (t === PAWN) s = '';
        else s = PIECE_LETTER[t];
        if (t === PAWN || (m.flags & FLAG.CAPTURE)) {
          // disambiguation
          const others = this.pseudoMoves(c, false).filter(o =>
            o.from !== m.from && o.to === m.to && o.piece === m.piece &&
            (() => {
              const u = this.makeMove(o);
              const ok = !this.isAttacked(this.kingSquare(c), -c);
              this.unmakeMove(u);
              return ok;
            })()
          );
          if (others.length) {
            const sameFile = others.some(o => (o.from & 7) === (m.from & 7));
            const sameRank = others.some(o => (o.from >> 3) === (m.from >> 3));
            if (!sameFile) s += FILES[m.from & 7];
            else if (!sameRank) s += 8 - (m.from >> 3);
            else s += sqName(m.from);
          }
        }
        if (m.flags & FLAG.CAPTURE) s += 'x';
        s += sqName(m.to);
        if (m.flags & FLAG.PROMO) s += '=' + PIECE_LETTER[typeOf(m.promotion)];
      }
      // check / mate suffix (caller may have flipped turn)
      const givingCheck = this.isAttacked(this.kingSquare(-c), c);
      if (givingCheck) {
        const replies = this.legalMoves(-c);
        s += replies.length ? '+' : '#';
      }
      return s;
    }

    isInsufficientMaterial() {
      const minors = [];
      for (let i = 0; i < 64; i++) {
        const p = this.board[i];
        if (!p) continue;
        const t = typeOf(p);
        if (t === PAWN || t === ROOK || t === QUEEN) return false;
        if (t === BISHOP || t === KNIGHT) minors.push({ t, color: colorOf(p), sqColor: ((i >> 3) + (i & 7)) & 1 });
      }
      if (minors.length <= 1) return true;
      if (minors.length === 2 && minors[0].t === BISHOP && minors[1].t === BISHOP &&
          minors[0].sqColor === minors[1].sqColor) return true;
      return false;
    }

    isThreefold() {
      return (this.posCount.get(this.posKey()) || 0) >= 3;
    }

    status() {
      const moves = this.legalMoves();
      if (!moves.length) {
        if (this.isCheck()) {
          const winner = -this.turn;
          return { over: true, result: winner === WHITE ? '1-0' : '0-1', winner, reason: 'checkmate' };
        }
        return { over: true, result: '1/2-1/2', winner: 0, reason: 'stalemate' };
      }
      if (this.halfmove >= 100) return { over: true, result: '1/2-1/2', winner: 0, reason: '50-move rule' };
      if (this.isThreefold()) return { over: true, result: '1/2-1/2', winner: 0, reason: 'threefold repetition' };
      if (this.isInsufficientMaterial()) return { over: true, result: '1/2-1/2', winner: 0, reason: 'insufficient material' };
      return { over: false, result: null, winner: 0, reason: '' };
    }
  }

  /* ---------------- Evaluation ---------------- */
  const VALUE = [0, 100, 320, 330, 500, 900, 20000];

  // Piece-square tables from White's perspective (row 0 = rank 8)
  const PST = {
    [PAWN]: [
       0,  0,  0,  0,  0,  0,  0,  0,
      50, 50, 50, 50, 50, 50, 50, 50,
      10, 10, 20, 30, 30, 20, 10, 10,
       5,  5, 10, 25, 25, 10,  5,  5,
       0,  0,  0, 20, 20,  0,  0,  0,
       5, -5,-10,  0,  0,-10, -5,  5,
       5, 10, 10,-20,-20, 10, 10,  5,
       0,  0,  0,  0,  0,  0,  0,  0
    ],
    [KNIGHT]: [
     -50,-40,-30,-30,-30,-30,-40,-50,
     -40,-20,  0,  0,  0,  0,-20,-40,
     -30,  0, 10, 15, 15, 10,  0,-30,
     -30,  5, 15, 20, 20, 15,  5,-30,
     -30,  0, 15, 20, 20, 15,  0,-30,
     -30,  5, 10, 15, 15, 10,  5,-30,
     -40,-20,  0,  5,  5,  0,-20,-40,
     -50,-40,-30,-30,-30,-30,-40,-50
    ],
    [BISHOP]: [
     -20,-10,-10,-10,-10,-10,-10,-20,
     -10,  0,  0,  0,  0,  0,  0,-10,
     -10,  0,  5, 10, 10,  5,  0,-10,
     -10,  5,  5, 10, 10,  5,  5,-10,
     -10,  0, 10, 10, 10, 10,  0,-10,
     -10, 10, 10, 10, 10, 10, 10,-10,
     -10,  5,  0,  0,  0,  0,  5,-10,
     -20,-10,-10,-10,-10,-10,-10,-20
    ],
    [ROOK]: [
       0,  0,  0,  0,  0,  0,  0,  0,
       5, 10, 10, 10, 10, 10, 10,  5,
      -5,  0,  0,  0,  0,  0,  0, -5,
      -5,  0,  0,  0,  0,  0,  0, -5,
      -5,  0,  0,  0,  0,  0,  0, -5,
      -5,  0,  0,  0,  0,  0,  0, -5,
      -5,  0,  0,  0,  0,  0,  0, -5,
       0,  0,  0,  5,  5,  0,  0,  0
    ],
    [QUEEN]: [
     -20,-10,-10, -5, -5,-10,-10,-20,
     -10,  0,  0,  0,  0,  0,  0,-10,
     -10,  0,  5,  5,  5,  5,  0,-10,
      -5,  0,  5,  5,  5,  5,  0, -5,
       0,  0,  5,  5,  5,  5,  0, -5,
     -10,  5,  5,  5,  5,  5,  0,-10,
     -10,  0,  5,  0,  0,  0,  0,-10,
     -20,-10,-10, -5, -5,-10,-10,-20
    ],
    KING_MG: [
     -30,-40,-40,-50,-50,-40,-40,-30,
     -30,-40,-40,-50,-50,-40,-40,-30,
     -30,-40,-40,-50,-50,-40,-40,-30,
     -30,-40,-40,-50,-50,-40,-40,-30,
     -20,-30,-30,-40,-40,-30,-30,-20,
     -10,-20,-20,-20,-20,-20,-20,-10,
      20, 20,  0,  0,  0,  0, 20, 20,
      20, 30, 10,  0,  0, 10, 30, 20
    ],
    KING_EG: [
     -50,-40,-30,-20,-20,-30,-40,-50,
     -30,-20,-10,  0,  0,-10,-20,-30,
     -30,-10, 20, 30, 30, 20,-10,-30,
     -30,-10, 30, 40, 40, 30,-10,-30,
     -30,-10, 30, 40, 40, 30,-10,-30,
     -30,-10, 20, 30, 30, 20,-10,-30,
     -30,-30,  0,  0,  0,  0,-30,-30,
     -50,-30,-30,-30,-30,-30,-30,-50
    ]
  };

  function evaluate(game) {
    const b = game.board;
    let mg = 0, eg = 0, phase = 0;
    const pawnFiles = [[0, 0, 0, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0, 0, 0]];
    let whiteBishops = 0, blackBishops = 0;

    for (let sq = 0; sq < 64; sq++) {
      const p = b[sq];
      if (!p) continue;
      const c = p > 0 ? 0 : 1; // 0 white, 1 black
      const t = typeOf(p);
      const idx = c === 0 ? sq : (sq ^ 56);
      const sign = c === 0 ? 1 : -1;
      const pstKey = t === KING ? 'KING_MG' : t;
      mg += sign * (VALUE[t] + PST[pstKey][idx]);
      eg += sign * (VALUE[t] + PST[t === KING ? 'KING_EG' : t][idx]);
      if (t === PAWN) pawnFiles[c][sq & 7]++;
      if (t === BISHOP) (c === 0 ? whiteBishops++ : blackBishops++);
      if (t === KNIGHT || t === BISHOP) phase += 1;
      if (t === ROOK) phase += 2;
      if (t === QUEEN) phase += 4;
    }
    phase = Math.min(phase, 24);

    // Pawn structure
    for (let c = 0; c < 2; c++) {
      const sign = c === 0 ? 1 : -1;
      const files = pawnFiles[c];
      for (let f = 0; f < 8; f++) {
        if (files[f] > 1) { mg -= 12 * (files[f] - 1); eg -= 18 * (files[f] - 1); }
        if (files[f]) {
          const isolated = (f === 0 || !files[f - 1]) && (f === 7 || !files[f + 1]);
          if (isolated) { mg -= 12; eg -= 14; }
        }
      }
    }
    if (whiteBishops >= 2) { mg += 28; eg += 40; }
    if (blackBishops >= 2) { mg -= 28; eg -= 40; }

    return Math.round((mg * phase + eg * (24 - phase)) / 24);
  }

  /* ---------------- AI Search ---------------- */
  const INF = 1000000, MATE = 100000;

  const LEVELS = {
    beginner: { label: 'Beginner', elo: '~400', depth: 1, time: 120, randomness: 130, blunder: 0.22 },
    casual:   { label: 'Casual',   elo: '~900', depth: 2, time: 250, randomness: 55,  blunder: 0.08 },
    club:     { label: 'Club',     elo: '~1400', depth: 3, time: 600, randomness: 18,  blunder: 0 },
    expert:   { label: 'Expert',   elo: '~1900', depth: 5, time: 1400, randomness: 0,  blunder: 0 }
  };

  function scoreMove(m, ttMove, killers, ply) {
    if (ttMove && m.from === ttMove.from && m.to === ttMove.to && m.promotion === ttMove.promotion) return 1000000;
    let s = 0;
    if (m.flags & FLAG.CAPTURE) {
      const victim = (m.flags & FLAG.EP) ? PAWN : typeOf(m.captured);
      s += 10000 + VALUE[victim] * 10 - VALUE[typeOf(m.piece)];
    }
    if (m.flags & FLAG.PROMO) s += 9000 + VALUE[typeOf(m.promotion)];
    if (m.flags & (FLAG.KCASTLE | FLAG.QCASTLE)) s += 60;
    if (killers && killers[ply]) {
      const k = killers[ply];
      if (k && k[0] && k[0].from === m.from && k[0].to === m.to) s += 800;
      if (k && k[1] && k[1].from === m.from && k[1].to === m.to) s += 700;
    }
    return s;
  }

  function quiesce(game, alpha, beta, ply, ctx) {
    ctx.nodes++;
    if ((ctx.nodes & 2047) === 0 && performance.now() > ctx.deadline) ctx.aborted = true;
    if (ctx.aborted) return evaluate(game) * game.turn;
    if (ply > 12) return evaluate(game) * game.turn;

    const stand = evaluate(game) * game.turn;
    if (stand >= beta) return beta;
    if (stand > alpha) alpha = stand;

    const moves = game.legalMoves(game.turn, true);
    moves.sort((a, b) => scoreMove(b, null, null, ply) - scoreMove(a, null, null, ply));
    for (let i = 0; i < moves.length; i++) {
      const m = moves[i];
      const u = game.makeMove(m);
      const score = -quiesce(game, -beta, -alpha, ply + 1, ctx);
      game.unmakeMove(u);
      if (ctx.aborted) return alpha;
      if (score >= beta) return beta;
      if (score > alpha) alpha = score;
    }
    return alpha;
  }

  function negamax(game, depth, alpha, beta, ply, ctx) {
    ctx.nodes++;
    if ((ctx.nodes & 2047) === 0 && performance.now() > ctx.deadline) ctx.aborted = true;
    if (ctx.aborted) return 0;

    // Draw checks (avoid searching terminal/repetition lines)
    if (ply > 0 && (game.halfmove >= 100 || game.isThreefold() || game.isInsufficientMaterial())) return 0;

    const origAlpha = alpha;
    const ttKey = game.hashA + ':' + game.hashB;
    const tt = ctx.tt.get(ttKey);
    let ttMove = null;
    if (tt) {
      ttMove = tt.move;
      if (tt.depth >= depth && ply > 0) {
        if (tt.flag === 0) return tt.score;
        if (tt.flag === 1 && tt.score >= beta) return tt.score;
        if (tt.flag === 2 && tt.score <= alpha) return tt.score;
      }
    }

    if (depth <= 0) return quiesce(game, alpha, beta, ply, ctx);

    const moves = game.legalMoves();
    if (!moves.length) return game.isCheck() ? -MATE + ply : 0;

    moves.sort((a, b) => scoreMove(b, ttMove, ctx.killers, ply) - scoreMove(a, ttMove, ctx.killers, ply));

    let best = -INF, bestMove = null;
    for (let i = 0; i < moves.length; i++) {
      const m = moves[i];
      const u = game.makeMove(m);
      const score = -negamax(game, depth - 1, -beta, -alpha, ply + 1, ctx);
      game.unmakeMove(u);
      if (ctx.aborted) return 0;
      if (score > best) { best = score; bestMove = m; }
      if (score > alpha) alpha = score;
      if (alpha >= beta) {
        if (!(m.flags & FLAG.CAPTURE)) {
          const k = ctx.killers[ply] || [null, null];
          if (!k[0] || k[0].from !== m.from || k[0].to !== m.to) {
            ctx.killers[ply] = [m, k[0]];
          }
        }
        break;
      }
    }
    const flag = best <= origAlpha ? 2 : best >= beta ? 1 : 0;
    if (ctx.tt.size > 120000) ctx.tt.clear();
    ctx.tt.set(ttKey, { depth, score: best, flag, move: bestMove });
    return best;
  }

  function findBestMove(game, levelKey = 'club') {
    const cfg = LEVELS[levelKey] || LEVELS.club;
    const rootMoves = game.legalMoves();
    if (!rootMoves.length) return null;
    if (rootMoves.length === 1) return { move: rootMoves[0], score: 0, depth: 1, nodes: 1 };

    const ctx = {
      nodes: 0, tt: new Map(), killers: [],
      start: performance.now(),
      deadline: performance.now() + cfg.time,
      aborted: false
    };

    let bestMove = rootMoves[0], bestScore = 0, completedDepth = 0;
    let ranked = [{ move: rootMoves[0], score: 0 }];

    for (let depth = 1; depth <= cfg.depth; depth++) {
      ctx.aborted = false;
      const ttMove = bestMove;
      rootMoves.sort((a, b) => scoreMove(b, ttMove, ctx.killers, 0) - scoreMove(a, ttMove, ctx.killers, 0));
      const scores = [];
      for (let i = 0; i < rootMoves.length; i++) {
        const m = rootMoves[i];
        const u = game.makeMove(m);
        const s = -negamax(game, depth - 1, -INF, INF, 1, ctx);
        game.unmakeMove(u);
        if (ctx.aborted) break;
        scores.push({ move: m, score: s });
      }
      if (!ctx.aborted || depth === 1) {
        scores.sort((a, b) => b.score - a.score);
        ranked = scores;
        bestMove = scores[0].move;
        bestScore = scores[0].score;
        completedDepth = depth;
      }
      if (ctx.aborted || Math.abs(bestScore) > MATE - 100) break;
    }

    // Controlled randomness for easier levels
    if (cfg.blunder && Math.random() < cfg.blunder && ranked.length > 2) {
      const pick = ranked[Math.min(ranked.length - 1, 2 + Math.floor(Math.random() * 4))];
      bestMove = pick.move;
      bestScore = pick.score;
    } else if (cfg.randomness > 0) {
      const top = ranked[0].score;
      const candidates = ranked.filter(r => top - r.score <= cfg.randomness);
      if (Math.random() < 0.65) {
        const pick = candidates[Math.floor(Math.random() * candidates.length)];
        bestMove = pick.move;
        bestScore = pick.score;
      }
    }
    return { move: bestMove, score: bestScore, depth: completedDepth, nodes: ctx.nodes };
  }

  global.ChessEngine = {
    EMPTY, PAWN, KNIGHT, BISHOP, ROOK, QUEEN, KING, WHITE, BLACK, FLAG, CASTLE,
    START_FEN, LEVELS, VALUE,
    Game, sqName, nameToSq, colorOf, typeOf, pieceChar, charToPiece,
    evaluate, findBestMove
  };
})(typeof window !== 'undefined' ? window : globalThis);
