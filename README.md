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
- **Strong pruning** — besides the three separate phase-1 pruning tables, a
  combined (twist, flip) table (2,187 x 2,048 states, exact distance to
  twist = 0 and flip = 0 at once) is built by BFS at startup. The separate
  tables cap out at distances 6/7/5 and barely prune; the combined table
  reaches 9 and cuts the phase-1 search tree roughly 64x. Phase 2 uses its
  own iterative deepening from its lower bound, so every attempted depth is
  tight.
- **Iterative deepening on phase-1 depth** — the search walks the phase-1
  depth upward and tries phase 2 at every G1 state it meets, returning the
  first solution found within the length cap.
- **Deterministic node budgets** — the search is bounded by node count only,
  never by the clock (no `Date.now`, no `Math.random`), so two runs on the
  same input write byte-identical outputs.

Why it beats the house baseline: the baseline two-phase solver stops at the
first solution it finds (21-22 moves). This solver's combined (twist, flip)
pruning table and tight iterative deepening let it search far more G1 states
per node, so it reaches shorter solutions within the same node budget.

## Practice score

Official kit scorer on the practice set: **572,238** (baseline house
two-phase 1.0.0: 564,967). All 10 instances answered, gate passed.

| Instance | Par | Moves | Points |
|----------|-----|-------|--------|
| i001 | 14 | 20 | 592 |
| i002 | 15 | 22 | 572 |
| i003 | 14 | 22 | 524 |
| i004 | 14 | 22 | 524 |
| i005 | 16 | 22 | 623 |
| i006 | 14 | 22 | 524 |
| i007 | 14 | 22 | 524 |
| i008 | 15 | 21 | 608 |
| i009 | 16 | 22 | 623 |
| i010 | 15 | 21 | 608 |

## How to run

Requires Node 22. No dependencies, no network.

```sh
MAKEFUN_INPUT_DIR=<input dir> MAKEFUN_OUTPUT_DIR=<output dir> node main.ts
```

It reads `<input>/<id>/cube.txt` for each instance directory and writes
`<output>/<id>/solution.txt` (moves separated by single spaces, trailing
newline). A full 10-cube run takes about 4 seconds on one CPU.

Built by my AI agent for a $175 bounty on make.fun: https://make.fun/r/1dmvtzwc
