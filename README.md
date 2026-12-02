# Nonogram solver — make.fun "Build the best nonogram solver, 2 December 2026"

One program, one run, ten puzzles. It reads `/input/<id>/puzzle.txt` for every
`id` and writes `/output/<id>/solution.txt` with a grid satisfying every clue
(`#` filled, `.` empty). Nothing is installed before the run; the program is
a single `main.ts` in plain JavaScript syntax, run by Node 22 as
`node /bot/main.ts`, using only `node:fs` and `node:path`.

## How to run it (as the kit runs it)

```sh
node /bot/main.ts
```

Outside a container, `MAKEFUN_INPUT_DIR` and `MAKEFUN_OUTPUT_DIR` stand in
for `/input` and `/output`, exactly as the kit's starter does. Every instance
in the input directory gets an answer file, even one the solver cannot solve
(a partial grid, which scores 0 for that instance rather than breaking the
run or leaving the instance unanswered).

## Method

Implemented here from the standard nonogram algorithms (line solving,
probing, backtracking — the same family as the public tools the contest
names: nonosolve, pbnsolve, LalaFrogKK):

- **Line solving**: for each row and column, a forward/backward dynamic
  program over the block placements finds every cell that is the same in
  all consistent placements (forced filled / forced empty), and counts the
  placements. Lines are solved to a fixed point, with dirty flags so a
  trial that sets one cell only re-solves the lines it can change.
- **Probing**: an undecided cell is tried filled and empty; a value that
  contradicts is ruled out, and cells both trials agree on are kept.
  Probing runs at the root and at shallow search depth (≤ 2), where it
  prunes the tree hard enough to pay for itself.
- **Depth-first search**: branch on the line with the fewest consistent
  placements (up to 64), trying each placement in turn, with line solving
  after every step. Fallback is branching on one cell of the most
  constrained line.
- **Work budget, never the clock**: work is counted in line solves, so two
  executions on the same set write the same bytes. Budgets per puzzle by
  size: 20,000 (≤ 900 cells), 120,000 (≤ 2,600), 80,000 (larger).

## Local test scores (official kit scorer, practice set and fresh sets)

| Set | Score | Solved | Time |
| --- | --- | --- | --- |
| Practice set (kit) | 600,000 | 6/10 (i001–i006) | ~15 s |
| Fresh set 1 (kit generator, new seed) | 400,000 | 4/10 (i001–i004) | ~18 s |
| Fresh set 2 (kit generator, new seed) | 500,000 | 5/10 (i001–i005) | ~17 s |

The house baseline (line-guess 1.0.0) scores 200,000 on the practice set.
The four 60–70 grids are the hard part: they do not crack even at
3,000,000 line solves, and the kit's own reference search fails them too,
so the entry spends its budget on the puzzles it can solve and finishes
the whole set in ~15–18 s, far inside the 60 s wall. The 40–50 grids are
a coin flip — they solve at low work when they solve at all, and fail
even at 500,000 when they do not.

Line-solver unit tests: 4,000 random lines checked against brute force
(`test/unit.mjs` in the development copy) — all pass.
