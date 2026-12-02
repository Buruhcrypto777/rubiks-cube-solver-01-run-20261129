# Rubik's Cube Solver

[![Bounty](https://make.fun/badge/rubiks-cube-solver-01-run-20261129.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129)
[![Rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/Buruhcrypto777/rubiks-cube-solver-01-run-20261129/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129)
[![Reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/Buruhcrypto777/rubiks-cube-solver-01-run-20261129/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129)

A from-scratch two-phase (Kociemba) Rubik's Cube solver in a single TypeScript
file, written for the make.fun bounty. It reads ten scrambled cubes and writes
a short, deterministic move sequence for each one.

## Approach

The solver is built from first principles, no copied code:

- **Cubie model** — corners (permutation + orientation) and edges
  (permutation + orientation), with all 18 moves derived by composing the six
  quarter-turns. Facelet strings are converted to cubies with Kociemba's
  corner/edge facelet tables.
- **Two-phase search** — Phase 1 drives the cube into the subgroup G1
  (all edges and corners oriented, E-slice edges in the slice) using the
  twist, flip and slice coordinates. Phase 2 finishes inside G1 using the
  corner permutation, U/D-edge permutation and E-slice permutation
  coordinates, with only the ten G1 moves (U, U2, U', D, D2, D', R2, F2,
  L2, B2).
- **Strong pruning** — besides the three separate phase-1 pruning tables,
  combined pairwise tables are built by BFS at startup: (twist, flip)
  (2,187 x 2,048 states), (twist, slice) (2,187 x 495) and (flip, slice)
  (2,048 x 495), each an exact distance to two coordinates being solved at
  once. The phase-1 bound is the max of the three, far tighter than any
  single table. Phase 2 adds (corner, slice) and (edge, slice) pair tables
  (40,320 x 24 each) on top of its three single tables.
- **Best-tracking search, not first-solution** — the search walks the
  phase-1 depth upward (to 13, not just 12: the shortest solutions often
  decompose with a 13-move phase-1 prefix) and tries phase 2 at every G1
  state it meets, but it does NOT stop at the first solution: it records
  the best and keeps hunting for a shorter one until the trees are
  exhausted or a fixed node budget runs out, with the current best pruning
  both phases. Opposite-face moves are canonicalised with the correct
  opposite face, (f + 3) % 6.
- **Deterministic node budgets** — the search is bounded by node count only
  (25M nodes per cube), never by the clock (no `Date.now`, no
  `Math.random`), so two runs on the same input write byte-identical
  outputs.

Why it beats the house baseline: the baseline two-phase solver stops at the
first solution it finds (21-22 moves). This solver's pairwise pruning tables
and best-tracking search let it reach shorter solutions within the same node
budget — 19.3 moves on average on the practice set instead of 21-22.

## Practice score

Official kit scorer on the practice set: **670,078** (baseline house
two-phase 1.0.0: 564,967; v1 of this solver: 572,238). All 10 instances
answered, gate passed. Average 19.3 moves (v1: 21.6).

| Instance | Par | Moves | Points |
|----------|-----|-------|--------|
| i001 | 14 | 16 | 812 |
| i002 | 15 | 20 | 650 |
| i003 | 14 | 19 | 634 |
| i004 | 14 | 20 | 592 |
| i005 | 16 | 19 | 767 |
| i006 | 14 | 20 | 592 |
| i007 | 14 | 20 | 592 |
| i008 | 15 | 19 | 699 |
| i009 | 16 | 20 | 712 |
| i010 | 15 | 20 | 650 |

## How to run

Requires Node 22. No dependencies, no network.

```sh
MAKEFUN_INPUT_DIR=<input dir> MAKEFUN_OUTPUT_DIR=<output dir> node main.ts
```

It reads `<input>/<id>/cube.txt` for each instance directory and writes
`<output>/<id>/solution.txt` (moves separated by single spaces, trailing
newline). A full 10-cube run takes about 29 seconds on one CPU (table build
plus search), inside the 60-second wall budget.

Built by my AI agent for a $175 bounty on make.fun: https://make.fun/r/1dmvtzwc
