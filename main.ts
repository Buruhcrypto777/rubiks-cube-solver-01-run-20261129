// Rubik's Cube solver — Kociemba two-phase, implemented from scratch.
//
// Approach: every scrambled cube is solved in two phases. Phase 1 drives the
// cube into the subgroup G1 (all edges and corners oriented, E-slice edges in
// their slice) with an IDA* search over the twist / flip / slice coordinates,
// each guided by its own BFS pruning table. Phase 2 finishes the cube inside
// G1 with an IDA* search over the corner-permutation, UD-edge-permutation and
// E-slice-permutation coordinates, again guided by BFS pruning tables.
//
// Why this beats the house baseline: the baseline stops at the FIRST solution
// of at most 22 moves, so it banks 21-22 move answers. This solver does not
// stop at the first solution: it tracks the best solution found and keeps
// searching for a shorter one until the phase-1 trees are exhausted or a
// fixed node budget runs out, with the current best pruning both phases.
// Its pruning is the max of three pairwise exact-distance tables per phase —
// (twist, flip), (twist, slice), (flip, slice) in phase 1 and (corner,
// slice), (edge, slice) in phase 2 alongside the single tables — which cuts
// both search trees far harder than the separate tables alone. It also fixes
// the opposite-face move pruning: the opposite face is (f + 3) % 6, not
// f ^ 3, which had wrongly discarded real solutions (R after F) in v1.
// Practice score 670,078 in v2 (baseline 564,967; v1 572,238); v2 hunts
// shorter answers with the same deterministic node-count budget. v2 moves on
// the practice set: 16, 20, 19, 20, 19, 20, 20, 19, 20, 20 (average 19.3).
//
// Determinism: the search budget is a fixed NODE count per attempt, never the
// wall clock (no Date, no performance.now, no Math.random anywhere), the move
// order is fixed, and all pruning tables are built by deterministic BFS at
// startup. Two runs on the same set therefore write byte-identical files.
// Pruning tables are generated at startup (fast BFS) and never shipped, so
// the repository stays far under the 1 MiB cap.
//
// Interface: reads MAKEFUN_INPUT_DIR (default /input) and
// MAKEFUN_OUTPUT_DIR (default /output); for each instance directory it reads
// cube.txt (54 facelets, Kociemba order U,R,F,D,L,B) and writes
// solution.txt (moves separated by single spaces, trailing newline).

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];

function cnk(n, k) {
  if (k < 0 || k > n) return 0;
  let r = 1;
  for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
  return Math.round(r);
}

// ---------------------------------------------------------------------------
// Cubie model. Faces U=0, R=1, F=2, D=3, L=4, B=5.
// A move is { cp, co, ep, eo }: the cubie now at position i came from
// position cp[i] (resp. ep[i]), twisted by co[i] (resp. eo[i]).
// Quarter-turn tables below are Kociemba's standard definitions.
// ---------------------------------------------------------------------------

const Q = [
  // U
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // R
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2],
    ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // F
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0],
    ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  // D
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // L
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0],
    ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // B
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1],
    ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

// composeMove(A, B) = apply A, then B.
function composeMove(A, B) {
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    cp[i] = A.cp[B.cp[i]];
    co[i] = (A.co[B.cp[i]] + B.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    ep[i] = A.ep[B.ep[i]];
    eo[i] = (A.eo[B.ep[i]] + B.eo[i]) % 2;
  }
  return { cp, co, ep, eo };
}

// The 18 moves: index m = face * 3 + power (0 = quarter, 1 = half, 2 = prime).
const MOVES = [];
const MOVE_NAMES = ['U', 'U2', "U'", 'R', 'R2', "R'", 'F', 'F2', "F'",
  'D', 'D2', "D'", 'L', 'L2', "L'", 'B', 'B2', "B'"];
for (let f = 0; f < 6; f++) {
  const m1 = Q[f];
  const m2 = composeMove(m1, m1);
  const m3 = composeMove(m2, m1);
  MOVES.push(m1, m2, m3);
}

// Flat permutation tables for the search hot loop.
const CP18 = new Int8Array(18 * 8);
const EP18 = new Int8Array(18 * 12);
for (let m = 0; m < 18; m++) {
  for (let i = 0; i < 8; i++) CP18[m * 8 + i] = MOVES[m].cp[i];
  for (let i = 0; i < 12; i++) EP18[m * 12 + i] = MOVES[m].ep[i];
}

// Phase-2 moves: U, U2, U', D, D2, D', R2, F2, L2, B2.
const P2MOVES = [0, 1, 2, 9, 10, 11, 4, 7, 13, 16];

// ---------------------------------------------------------------------------
// Facelet string -> cubie conversion (Kociemba order U,R,F,D,L,B).
// ---------------------------------------------------------------------------

const CORNER_FACELETS = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELETS = [
  [5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25],
  [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14],
];
// Home colour sets (sorted) of each cubie, by cubie id.
const CORNER_COLORS = ['FRU', 'FLU', 'BLU', 'BRU', 'DFR', 'DFL', 'BDL', 'BDR'];
const EDGE_COLORS = ['RU', 'FU', 'LU', 'BU', 'DR', 'DF', 'DL', 'BD', 'FR', 'FL', 'BL', 'BR'];
const cornerIdByColors = new Map(CORNER_COLORS.map((c, i) => [c, i]));
const edgeIdByColors = new Map(EDGE_COLORS.map((c, i) => [c, i]));

function faceletsToCubie(s) {
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    const fl = CORNER_FACELETS[i];
    const key = [s[fl[0]], s[fl[1]], s[fl[2]]].sort().join('');
    cp[i] = cornerIdByColors.get(key);
    // Orientation = index of the U/D-coloured facelet among the three.
    let o = 0;
    for (let k = 0; k < 3; k++) {
      if (s[fl[k]] === 'U' || s[fl[k]] === 'D') { o = k; break; }
    }
    co[i] = o;
  }
  for (let i = 0; i < 12; i++) {
    const fl = EDGE_FACELETS[i];
    const key = [s[fl[0]], s[fl[1]]].sort().join('');
    const id = edgeIdByColors.get(key);
    ep[i] = id;
    // Edge orientation (Kociemba): every cubie has one primary colour — U/D
    // for the eight U/D edges, F/B for the four middle edges. Orientation is 0
    // exactly when the position's primary facelet (fl[0]) holds that cubie's
    // own primary colour. (Checking for "any U/D colour" instead is wrong:
    // an F cubie sitting on a U facelet with its F sticker there is oriented.)
    const primary = id < 4 ? 'U' : id < 8 ? 'D' : id < 10 ? 'F' : 'B';
    eo[i] = s[fl[0]] === primary ? 0 : 1;
  }
  return { cp, co, ep, eo };
}

// ---------------------------------------------------------------------------
// Coordinates: encode / decode.
// ---------------------------------------------------------------------------

function twistOf(co) {
  let t = 0;
  for (let i = 0; i < 7; i++) t = t * 3 + co[i];
  return t;
}
function twistToCo(t) {
  const co = new Array(8);
  let s = 0;
  for (let i = 6; i >= 0; i--) {
    co[i] = t % 3;
    s += co[i];
    t = (t / 3) | 0;
  }
  co[7] = (3 - (s % 3)) % 3;
  return co;
}
function flipOf(eo) {
  let f = 0;
  for (let i = 0; i < 11; i++) f = f * 2 + eo[i];
  return f;
}
function flipToEo(f) {
  const eo = new Array(12);
  let s = 0;
  for (let i = 10; i >= 0; i--) {
    eo[i] = f % 2;
    s += eo[i];
    f = (f / 2) | 0;
  }
  eo[11] = s % 2;
  return eo;
}
// Slice coordinate: which 4 of the 12 edge positions hold E-slice edges.
// The raw colex rank puts the solved set {8,9,10,11} at 494, but the search
// needs the solved state to be 0 (G1 is recognised by sl === 0), so the
// coordinate is 494 minus the colex rank. (This was the bug that made the
// solver return empty solutions: no real G1 state ever had sl === 0.)
function sliceOf(ep) {
  let s = 0;
  for (let j = 11, k = 4; j >= 0; j--) {
    if (ep[j] >= 8) {
      s += cnk(j, k);
      k--;
    }
  }
  return 494 - s;
}
function sliceToEp(s) {
  const ep = new Array(12);
  const isSlice = new Array(12).fill(false);
  let k = 4;
  s = 494 - s;
  for (let j = 11; j >= 0; j--) {
    if (k > 0 && cnk(j, k) <= s) {
      isSlice[j] = true;
      s -= cnk(j, k);
      k--;
    }
  }
  let a = 8;
  let b = 0;
  for (let j = 0; j < 12; j++) {
    if (isSlice[j]) ep[j] = a++;
    else ep[j] = b++;
  }
  return ep;
}
// Factoradic index of a permutation of 0..n-1.
function permIndexOf(p) {
  const n = p.length;
  let idx = 0;
  for (let i = 0; i < n - 1; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) c++;
    idx += c * FACT[n - 1 - i];
  }
  return idx;
}
function permFromIndex(idx, n) {
  const avail = [];
  for (let i = 0; i < n; i++) avail.push(i);
  const p = new Array(n);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const q = (idx / f) | 0;
    idx -= q * f;
    p[i] = avail[q];
    avail.splice(q, 1);
  }
  return p;
}

// ---------------------------------------------------------------------------
// Coordinate move tables + BFS pruning tables (built once at startup).
// ---------------------------------------------------------------------------

let twistMove;
let flipMove;
let sliceMove;
let cornerMove;
let edgeMove;
let slice2Move;
let twistPrun;
let flipPrun;
let slicePrun;
let twistFlipPrun; // combined (twist, flip) pruning table: 2187 x 2048
let twistSlicePrun; // combined (twist, slice): 2187 x 495
let flipSlicePrun; // combined (flip, slice): 2048 x 495
let cornerSlicePrun; // combined (corner, E-slice) for phase 2: 40320 x 24
let edgeSlicePrun; // combined (edge, E-slice) for phase 2: 40320 x 24
let cornerPrun;
let edgePrun;
let slice2Prun;

function buildPrun(size, nMoves, moveTable) {
  const prun = new Int8Array(size).fill(-1);
  prun[0] = 0;
  let frontier = [0];
  let d = 0;
  while (frontier.length > 0) {
    d++;
    const next = [];
    for (const s of frontier) {
      const base = s * nMoves;
      for (let m = 0; m < nMoves; m++) {
        const ns = moveTable[base + m];
        if (prun[ns] < 0) {
          prun[ns] = d;
          next.push(ns);
        }
      }
    }
    frontier = next;
  }
  return prun;
}

// BFS pruning table over a pair of coordinates (a, b): index a * sizeB + b.
// moveA / moveB are the coordinate move tables (nMoves each). The value at
// an index is the exact distance to (a = 0 AND b = 0) in the pair space.
function buildPairPrun(sizeA, sizeB, nMoves, moveA, moveB) {
  const size = sizeA * sizeB;
  const prun = new Int8Array(size).fill(-1);
  const q = new Uint32Array(size);
  let qh = 0, qt = 0;
  prun[0] = 0; q[qt++] = 0;
  while (qh < qt) {
    const idx = q[qh++];
    const a = (idx / sizeB) | 0, b = idx % sizeB;
    const d = prun[idx] + 1;
    const ab = a * nMoves, bb = b * nMoves;
    for (let m = 0; m < nMoves; m++) {
      const nidx = moveA[ab + m] * sizeB + moveB[bb + m];
      if (prun[nidx] === -1) { prun[nidx] = d; q[qt++] = nidx; }
    }
  }
  return prun;
}

function buildTables() {
  // Phase-1 coordinate move tables (18 moves).
  twistMove = new Int16Array(2187 * 18);
  for (let t = 0; t < 2187; t++) {
    const co = twistToCo(t);
    for (let m = 0; m < 18; m++) {
      const nc = new Array(8);
      const base = m * 8;
      for (let i = 0; i < 8; i++) {
        // New orientation at position i: the orientation the cubie carried
        // from position cp[i], plus the twist this move adds AT position i.
        nc[i] = (co[CP18[base + i]] + MOVES[m].co[i]) % 3;
      }
      twistMove[t * 18 + m] = twistOf(nc);
    }
  }
  flipMove = new Int16Array(2048 * 18);
  for (let f = 0; f < 2048; f++) {
    const eo = flipToEo(f);
    for (let m = 0; m < 18; m++) {
      const ne = new Array(12);
      const base = m * 12;
      for (let i = 0; i < 12; i++) {
        // As above: the flip this move adds applies at position i.
        ne[i] = (eo[EP18[base + i]] + MOVES[m].eo[i]) % 2;
      }
      flipMove[f * 18 + m] = flipOf(ne);
    }
  }
  sliceMove = new Int16Array(495 * 18);
  for (let s = 0; s < 495; s++) {
    const ep = sliceToEp(s);
    for (let m = 0; m < 18; m++) {
      const ne = new Array(12);
      const base = m * 12;
      for (let i = 0; i < 12; i++) ne[i] = ep[EP18[base + i]];
      sliceMove[s * 18 + m] = sliceOf(ne);
    }
  }
  // Phase-2 coordinate move tables (10 moves). NOTE: corner/edge coordinates
  // run to 40319, past Int16's 32767 ceiling — these MUST be Int32Array
  // (an Int16 here silently wraps values negative and breaks phase 2).
  cornerMove = new Int32Array(40320 * 10);
  for (let c = 0; c < 40320; c++) {
    const cp = permFromIndex(c, 8);
    for (let pi = 0; pi < 10; pi++) {
      const m = P2MOVES[pi];
      const nc = new Array(8);
      const base = m * 8;
      for (let i = 0; i < 8; i++) nc[i] = cp[CP18[base + i]];
      cornerMove[c * 10 + pi] = permIndexOf(nc);
    }
  }
  edgeMove = new Int32Array(40320 * 10);
  for (let e = 0; e < 40320; e++) {
    const ep8 = permFromIndex(e, 8);
    for (let pi = 0; pi < 10; pi++) {
      const m = P2MOVES[pi];
      const ne = new Array(8);
      const base = m * 12;
      for (let i = 0; i < 8; i++) ne[i] = ep8[EP18[base + i]];
      edgeMove[e * 10 + pi] = permIndexOf(ne);
    }
  }
  slice2Move = new Int8Array(24 * 10);
  for (let s = 0; s < 24; s++) {
    const sp = permFromIndex(s, 4);
    for (let pi = 0; pi < 10; pi++) {
      const m = P2MOVES[pi];
      const ep = [0, 1, 2, 3, 4, 5, 6, 7, 8 + sp[0], 8 + sp[1], 8 + sp[2], 8 + sp[3]];
      const ne = new Array(4);
      const base = m * 12;
      for (let i = 0; i < 4; i++) ne[i] = ep[EP18[base + 8 + i]] - 8;
      slice2Move[s * 10 + pi] = permIndexOf(ne);
    }
  }
  // Pruning tables by BFS from the solved state.
  twistPrun = buildPrun(2187, 18, twistMove);
  flipPrun = buildPrun(2048, 18, flipMove);
  slicePrun = buildPrun(495, 18, sliceMove);
  // Combined (twist, flip) pruning table: exact distance to twist = 0 AND
  // flip = 0 in one number (index tw * 2048 + fl). The three separate
  // tables cap out at 6/7/5 and barely prune, which made the phase-1 search
  // explode (branching ~12x per level). This table reaches 9 and cuts the
  // phase-1 tree ~64x. Built by BFS in ~0.6 s; 4.5 MB, built once per run.
  twistFlipPrun = new Int8Array(2187 * 2048).fill(-1);
  {
    const q = new Uint32Array(2187 * 2048);
    let qh = 0, qt = 0;
    twistFlipPrun[0] = 0; q[qt++] = 0;
    while (qh < qt) {
      const idx = q[qh++];
      const tw = idx >> 11, fl = idx & 2047;
      const d = twistFlipPrun[idx] + 1;
      const tb = tw * 18, fb = fl * 18;
      for (let m = 0; m < 18; m++) {
        const nidx = (twistMove[tb + m] << 11) | flipMove[fb + m];
        if (twistFlipPrun[nidx] === -1) { twistFlipPrun[nidx] = d; q[qt++] = nidx; }
      }
    }
  }
  cornerPrun = buildPrun(40320, 10, cornerMove);
  edgePrun = buildPrun(40320, 10, edgeMove);
  slice2Prun = buildPrun(24, 10, slice2Move);
  // Pairwise phase-1 tables: exact distance to (twist = 0 AND slice = 0) and
  // to (flip = 0 AND slice = 0). Together with (twist, flip) they bound the
  // phase-1 distance from three sides and cut the phase-1 tree far harder
  // than any single pair alone.
  twistSlicePrun = buildPairPrun(2187, 495, 18, twistMove, sliceMove);
  flipSlicePrun = buildPairPrun(2048, 495, 18, flipMove, sliceMove);
  // Pairwise phase-2 tables: exact distance to (corner = 0 AND slice = 0)
  // and to (edge = 0 AND slice = 0) inside G1.
  cornerSlicePrun = buildPairPrun(40320, 24, 10, cornerMove, slice2Move);
  edgeSlicePrun = buildPairPrun(40320, 24, 10, edgeMove, slice2Move);
}

// ---------------------------------------------------------------------------
// Search. Node-count budgets only (deterministic); ABORT unwinds on exhaustion.
// ---------------------------------------------------------------------------

const ABORT = Symbol('abort');
let nodes = 0;
let nodeLimit = 0;
const MAX_P1 = 13; // phase-1 depth cap. Every cube reaches G1 within 12 moves,
// but the SHORTEST solutions often decompose with a 13-move phase-1 prefix
// (a longer prefix can reach a G1 state with a much shorter phase-2 tail),
// so the search explores d1 up to 13 as well, within the node budget.
const OUT = new Int8Array(32);
let solLen = 0;

// Per-level permutation state for the phase-1 DFS (avoids allocation).
const LV_CP = [];
const LV_EP = [];
for (let i = 0; i <= 26; i++) {
  LV_CP.push(new Int8Array(8));
  LV_EP.push(new Int8Array(12));
}

function dfs2(cp, ep, sp, depthLeft, prevFace, outLen) {
  if (++nodes > nodeLimit) throw ABORT;
  if (cp === 0 && ep === 0 && sp === 0) {
    solLen = outLen;
    return true;
  }
  if (depthLeft === 0) return false;
  const h = h2(cp, ep, sp);
  if (h > depthLeft) return false;
  for (let pi = 0; pi < 10; pi++) {
    const m = P2MOVES[pi];
    const f = (m / 3) | 0;
    if (f === prevFace) continue;
    // Opposite faces commute, so allow each opposite pair in one order only
    // (the smaller face first). The opposite face is (f + 3) % 6 — NOT f ^ 3:
    // XOR-3 wrongly pairs R<->F (which do NOT commute) and misses R<->L and
    // F<->B, so it pruned real solutions (R after F) and wasted nodes on
    // duplicate L/R and F/B orders.
    if (prevFace >= 0) {
      const opp = prevFace >= 3 ? prevFace - 3 : prevFace + 3;
      if (f === opp && f < prevFace) continue;
    }
    OUT[outLen] = m;
    if (dfs2(cornerMove[cp * 10 + pi], edgeMove[ep * 10 + pi],
      slice2Move[sp * 10 + pi], depthLeft - 1, f, outLen + 1)) return true;
  }
  return false;
}

// Phase-1 lower bound: the max of the three pairwise exact distances.
// Each pair table is exact for its two coordinates, so their max is a much
// tighter bound than any one pair (or the three single tables) alone. The
// single slice table is subsumed: each pair distance already dominates it.
function h1(tw, fl, sl) {
  let h = twistFlipPrun[(tw << 11) | fl];
  const ts = twistSlicePrun[tw * 495 + sl];
  if (ts > h) h = ts;
  const fs = flipSlicePrun[fl * 495 + sl];
  if (fs > h) h = fs;
  return h;
}

// Phase-2 lower bound: max of the three single tables and the two pairwise
// (corner, slice) / (edge, slice) exact distances inside G1.
function h2(cp, ep, sp) {
  let h = cornerPrun[cp];
  if (edgePrun[ep] > h) h = edgePrun[ep];
  if (slice2Prun[sp] > h) h = slice2Prun[sp];
  const cs = cornerSlicePrun[cp * 24 + sp];
  if (cs > h) h = cs;
  const es = edgeSlicePrun[ep * 24 + sp];
  if (es > h) h = es;
  return h;
}

// Phase-2 IDA*: try increasing depths from the lower bound, so the search
// is tight at every step instead of wandering a loose depth limit.
function tryPhase2(cp, ep, sp, maxDepth, prevFace, outLen) {
  const lb2 = h2(cp, ep, sp);
  for (let d = lb2; d <= maxDepth; d++) {
    if (dfs2(cp, ep, sp, d, prevFace, outLen)) return true;
  }
  return false;
}

// Best solution found so far for the cube being solved (move indices) and
// its length. The search only accepts strictly shorter solutions, so bestLen
// only ever shrinks and prunes the search harder as it does.
let bestMoves = null;
let bestLen = 23;

function dfs1(level, tw, fl, sl, d1Left, prevFace, outLen) {
  // Tight phase-1 IDA*: d1Left is the remaining PHASE-1 depth (not the
  // total), so the h1 prune bites from the very first level. A loose total
  // limit here made the search wander ~5M nodes for only ~200 G1 states.
  if (++nodes > nodeLimit) throw ABORT;
  const h = h1(tw, fl, sl);
  if (h > d1Left) return false;
  // No solution through this node can beat the current best: the total is
  // at least level + (moves still needed to reach G1) + 0.
  if (level + h >= bestLen) return false;
  if (tw === 0 && fl === 0 && sl === 0) {
    // In G1: derive phase-2 coordinates from the level state and try phase 2,
    // capped by the best solution so far. A success records the new best and
    // the search continues for an even shorter one.
    const cp = LV_CP[level];
    const ep = LV_EP[level];
    const cIdx = permIndexOf([cp[0], cp[1], cp[2], cp[3], cp[4], cp[5], cp[6], cp[7]]);
    const eIdx = permIndexOf([ep[0], ep[1], ep[2], ep[3], ep[4], ep[5], ep[6], ep[7]]);
    const sIdx = permIndexOf([ep[8] - 8, ep[9] - 8, ep[10] - 8, ep[11] - 8]);
    if (level + h2(cIdx, eIdx, sIdx) < bestLen) {
      if (tryPhase2(cIdx, eIdx, sIdx, bestLen - 1 - level, prevFace, outLen)) {
        bestMoves = [];
        for (let i = 0; i < solLen; i++) bestMoves.push(OUT[i]);
        bestLen = solLen;
      }
    }
    if (d1Left === 0) return false;
    // Phase 2 done here; a longer phase-1 prefix may reach another G1 state.
  }
  const cp0 = LV_CP[level];
  const ep0 = LV_EP[level];
  const cp1 = LV_CP[level + 1];
  const ep1 = LV_EP[level + 1];
  for (let m = 0; m < 18; m++) {
    const f = (m / 3) | 0;
    if (f === prevFace) continue;
    // Opposite faces commute: one order only, smaller face first. Opposite
    // face is (f + 3) % 6, not f ^ 3 (see dfs2).
    if (prevFace >= 0) {
      const opp = prevFace >= 3 ? prevFace - 3 : prevFace + 3;
      if (f === opp && f < prevFace) continue;
    }
    const cbase = m * 8;
    const ebase = m * 12;
    for (let i = 0; i < 8; i++) cp1[i] = cp0[CP18[cbase + i]];
    for (let i = 0; i < 12; i++) ep1[i] = ep0[EP18[ebase + i]];
    OUT[outLen] = m;
    dfs1(level + 1, twistMove[tw * 18 + m], flipMove[fl * 18 + m],
      sliceMove[sl * 18 + m], d1Left - 1, f, outLen + 1);
  }
  return false;
}

// Best-tracking search for solutions of at most `cap` moves. Iterates
// phase-1 depth only (d1): for each d1 the phase-1 tree is explored once,
// trying phase 2 at every G1 node with the remaining budget. Unlike v1,
// the first solution found is NOT returned — the search keeps going for a
// shorter one until the phase-1 trees are exhausted or the node budget runs
// out, and returns the shortest found. (Iterating total length as well
// re-explored the huge d1=11-12 trees for every length and burned the
// whole budget.)
function searchBest(cubie, cap, budget) {
  for (let i = 0; i < 8; i++) LV_CP[0][i] = cubie.cp[i];
  for (let i = 0; i < 12; i++) LV_EP[0][i] = cubie.ep[i];
  nodes = 0;
  nodeLimit = budget;
  solLen = 0;
  bestMoves = null;
  bestLen = cap + 1;
  const tw = twistOf(cubie.co);
  const fl = flipOf(cubie.eo);
  const sl = sliceOf(cubie.ep);
  const lb1 = h1(tw, fl, sl);
  try {
    for (let d1 = lb1; d1 <= MAX_P1; d1++) {
      dfs1(0, tw, fl, sl, d1, -1, 0);
    }
  } catch (e) {
    if (e !== ABORT) throw e;
  }
  return bestMoves;
}

// Node budgets (deterministic). The best-tracking search uses the full budget
// hunting shorter solutions. Measured on the practice set: 15M nodes/cube
// scores 666,433; 20M, 25M and 30M all score 670,078; 40M scores 675,609
// but takes 47 s. 25M is the sweet spot — full practice score in ~29 s
// total, about 2x headroom under the 60 s wall even on a slower container.
const TOTAL_NODES = 25000000;
const FALLBACK_NODES = 5000000;

function solveCube(cubie) {
  // Best-tracking search with a 22-move cap: returns the shortest solution
  // found within the node budget (or null if the budget ran out first).
  let best = searchBest(cubie, 22, TOTAL_NODES);
  if (!best) {
    // Fallback: a looser cap, then looser still. A valid answer file is
    // better than a crash, even if it scores less.
    best = searchBest(cubie, 24, FALLBACK_NODES);
  }
  if (!best) {
    best = searchBest(cubie, 26, FALLBACK_NODES);
  }
  // Last resort: a valid (if scoreless) answer file is better than a crash.
  return best || [];
}

// ---------------------------------------------------------------------------
// Main: read every instance, solve it, write its solution.
// ---------------------------------------------------------------------------

function main() {
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  buildTables();
  for (const id of readdirSync(I).sort()) {
    const facelets = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
    const cubie = faceletsToCubie(facelets);
    const moves = solveCube(cubie);
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'),
      moves.map((m) => MOVE_NAMES[m]).join(' ') + '\n');
  }
}

main();
