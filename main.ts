// Nonogram solver — make.fun "Build the best nonogram solver, 2 December 2026".
//
// One program, one run, ten puzzles. Reads /input/<id>/puzzle.txt for every
// id and writes /output/<id>/solution.txt with a grid satisfying every clue
// ('#' filled, '.' empty). Plain JavaScript syntax, Node 22, no dependencies,
// nothing installed before the run.
//
// Method (implemented here from the standard nonogram algorithms):
//   1. Line solving: for each row/column, a forward/backward dynamic program
//      over the block placements finds every cell that is the same in all
//      consistent placements (forced filled / forced empty), and counts the
//      placements. Lines are solved to a fixed point, with dirty flags so a
//      trial that sets one cell only re-solves the lines it can change.
//   2. Probing: an undecided cell is tried filled and empty; a value that
//      contradicts is ruled out, and cells both trials agree on are kept.
//   3. Depth-first search: branch on the line with the fewest consistent
//      placements (more than one), trying each placement in turn, with
//      line solving after every step. Fallback is branching on one cell of
//      the most constrained line.
// Work is budgeted in line solves, never by the clock, so two executions
// on the same set write the same bytes.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

// ---------------------------------------------------------------------------
// Line solver
//
// For one line (an array of UNKNOWN/FILLED/EMPTY cells) and its clue (block
// lengths), find the cells every consistent placement agrees on, and count
// the consistent placements (capped, so a huge count stays cheap).
// fwd[j][i]: the first j blocks fit in cells [0, i).
// bwd[j][i]: blocks j..k-1 fit in cells [i, L).
// cnt[j][i]: the number of ways to place the first j blocks in [0, i),
//   capped at COUNT_CAP + 1.
// ---------------------------------------------------------------------------
const COUNT_CAP = 16;
// Branching tries a whole line's placements; a line with up to this many
// placements is still a good branch (each placement constrains the line).
const BRANCH_CAP = 64;

class LineSolver {
  constructor(maxLen, maxBlocks) {
    this.L = maxLen;
    this.K = maxBlocks;
    const w = maxLen + 2;
    this.w = w;
    this.fwd = new Uint8Array((maxBlocks + 1) * w);
    this.bwd = new Uint8Array((maxBlocks + 1) * w);
    this.cnt = new Uint32Array((maxBlocks + 1) * w);
    this.canEmpty = new Uint8Array(maxLen);
    this.fillMark = new Int32Array(maxLen + 1);
    this.emptyPref = new Int32Array(maxLen + 1);
    this.filledPref = new Int32Array(maxLen + 1);
  }

  // Solve `line` (length L) against `clue` into `out`. Returns { ok, count }.
  // `out[c]` is FILLED / EMPTY / UNKNOWN for each cell; cells already set in
  // `line` are copied through unchanged.
  solve(line, clue, out) {
    const L = line.length;
    const k = clue.length;
    const w = this.w;
    const fwd = this.fwd;
    const bwd = this.bwd;
    const cnt = this.cnt;
    // Zero the scratch buffers: boundary entries the passes below do not
    // write (fwd[j][0] and cnt[j][0] for j >= 1, bwd[j][L] for j < k) must
    // read 0, never a value left over from a previous line.
    fwd.fill(0);
    bwd.fill(0);
    cnt.fill(0);
    const emptyPref = this.emptyPref;
    const filledPref = this.filledPref;
    for (let i = 0; i < L; i++) {
      emptyPref[i + 1] = emptyPref[i] + (line[i] === EMPTY ? 1 : 0);
      filledPref[i + 1] = filledPref[i] + (line[i] === FILLED ? 1 : 0);
    }
    const noEmpty = (a, b) => emptyPref[b] - emptyPref[a] === 0;
    const noFilled = (a, b) => filledPref[b] - filledPref[a] === 0;

    // Forward pass: feasibility and placement counts.
    for (let i = 0; i <= L; i++) {
      fwd[i] = noFilled(0, i) ? 1 : 0;
      cnt[i] = fwd[i];
    }
    for (let j = 1; j <= k; j++) {
      const len = clue[j - 1];
      const base = j * w;
      const prev = (j - 1) * w;
      for (let i = 1; i <= L; i++) {
        let ok = fwd[base + i - 1] === 1 && line[i - 1] !== FILLED;
        let n = ok ? cnt[base + i - 1] : 0;
        const s = i - len;
        if (s >= 0 && noEmpty(s, i)) {
          let left = false;
          let leftN = 0;
          if (j === 1) {
            left = fwd[s] === 1;
            leftN = cnt[s];
          } else if (s >= 1 && line[s - 1] !== FILLED && fwd[prev + s - 1] === 1) {
            left = true;
            leftN = cnt[prev + s - 1];
          }
          if (left) {
            ok = true;
            n += leftN;
            if (n > COUNT_CAP) n = COUNT_CAP + 1;
          }
        }
        fwd[base + i] = ok ? 1 : 0;
        cnt[base + i] = n > COUNT_CAP ? COUNT_CAP + 1 : n;
      }
    }
    if (fwd[k * w + L] !== 1) return { ok: false, count: 0 };
    const count = cnt[k * w + L];

    // Backward pass: feasibility only.
    for (let i = 0; i <= L; i++) bwd[k * w + i] = noFilled(i, L) ? 1 : 0;
    for (let j = k - 1; j >= 0; j--) {
      const len = clue[j];
      const base = j * w;
      const next = (j + 1) * w;
      for (let i = L - 1; i >= 0; i--) {
        let ok = line[i] !== FILLED && bwd[base + i + 1] === 1;
        const e = i + len;
        if (!ok && e <= L && noEmpty(i, e)) {
          if (j === k - 1) ok = bwd[k * w + e] === 1;
          else ok = e < L && line[e] !== FILLED && bwd[next + e + 1] === 1;
        }
        bwd[base + i] = ok ? 1 : 0;
      }
    }

    // Forced cells: canEmpty / canFill per cell.
    const canEmpty = this.canEmpty;
    const fillMark = this.fillMark;
    canEmpty.fill(0, 0, L);
    fillMark.fill(0, 0, L + 1);
    for (let c = 0; c < L; c++) {
      if (line[c] === FILLED) continue;
      for (let j = 0; j <= k; j++) {
        if (fwd[j * w + c] === 1 && bwd[j * w + c + 1] === 1) {
          canEmpty[c] = 1;
          break;
        }
      }
    }
    for (let j = 0; j < k; j++) {
      const len = clue[j];
      for (let s = 0; s + len <= L; s++) {
        if (!noEmpty(s, s + len)) continue;
        const left = j === 0
          ? fwd[s] === 1
          : s >= 1 && line[s - 1] !== FILLED && fwd[j * w + s - 1] === 1;
        if (!left) continue;
        const e = s + len;
        const right = j === k - 1
          ? bwd[k * w + e] === 1
          : e < L && line[e] !== FILLED && bwd[(j + 1) * w + e + 1] === 1;
        if (!right) continue;
        fillMark[s]++;
        fillMark[e]--;
      }
    }
    let run = 0;
    for (let c = 0; c < L; c++) {
      run += fillMark[c];
      const f = run > 0;
      const e = canEmpty[c] === 1;
      if (line[c] !== UNKNOWN) {
        out[c] = line[c];
      } else if (!f && !e) {
        return { ok: false, count: 0 };
      } else {
        out[c] = f && e ? UNKNOWN : f ? FILLED : EMPTY;
      }
    }
    return { ok: true, count };
  }

  // Enumerate up to `cap` consistent placements of `line` against `clue`.
  // Each placement is an array of block start positions. Returns null when
  // there are more than `cap` placements (the line is a bad branch choice).
  enumerate(line, clue, cap) {
    const L = line.length;
    const k = clue.length;
    const out = [];
    const starts = new Array(k);
    const rec = (j, pos) => {
      if (out.length > cap) return;
      // The cell right after the previous block is the separator: it must
      // be empty, and no block can cover it, so a known-filled separator
      // kills this branch outright.
      if (j > 0 && line[pos - 1] === FILLED) return;
      if (j === k) {
        for (let c = pos; c < L; c++) if (line[c] === FILLED) return;
        out.push(starts.slice());
        return;
      }
      const len = clue[j];
      for (let s = pos; s + len <= L; s++) {
        let bad = false;
        for (let c = pos; c < s; c++) if (line[c] === FILLED) { bad = true; break; }
        if (bad) break;
        if (s > 0 && line[s - 1] === FILLED) continue;
        for (let c = s; c < s + len; c++) if (line[c] === EMPTY) { bad = true; break; }
        if (bad) continue;
        starts[j] = s;
        rec(j + 1, s + len + 1);
        if (out.length > cap) return;
      }
    };
    rec(0, 0);
    return out.length > cap ? null : out;
  }
}

// ---------------------------------------------------------------------------
// Puzzle solving
// ---------------------------------------------------------------------------
function parsePuzzle(text) {
  const lines = text.trim().split('\n');
  const [width, height] = lines[0].split(' ').map(Number);
  const clue = (l) => (l.trim() === '0' ? [] : l.trim().split(/\s+/).map(Number));
  const rows = lines.slice(1, 1 + height).map(clue);
  const cols = lines.slice(1 + height, 1 + height + width).map(clue);
  return { width, height, rows, cols };
}

function verifyPuzzle(p, grid) {
  const clueOf = (cells) => {
    const out = [];
    let run = 0;
    for (const c of cells) {
      if (c === FILLED) run++;
      else if (run > 0) { out.push(run); run = 0; }
    }
    if (run > 0) out.push(run);
    return out;
  };
  const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
  for (let y = 0; y < p.height; y++) {
    if (!same(clueOf(grid.subarray(y * p.width, (y + 1) * p.width)), p.rows[y])) return false;
  }
  for (let x = 0; x < p.width; x++) {
    const col = [];
    for (let y = 0; y < p.height; y++) col.push(grid[y * p.width + x]);
    if (!same(clueOf(col), p.cols[x])) return false;
  }
  return true;
}

class Solver {
  constructor(puzzle, budget) {
    this.p = puzzle;
    this.W = puzzle.width;
    this.H = puzzle.height;
    this.budget = budget; // shared { work, limit } in line solves
    const maxLen = Math.max(this.W, this.H);
    let maxBlocks = 0;
    for (const c of [...puzzle.rows, ...puzzle.cols]) maxBlocks = Math.max(maxBlocks, c.length);
    this.ls = new LineSolver(maxLen, maxBlocks);
    this.rowBuf = new Int8Array(this.W);
    this.rowOut = new Int8Array(this.W);
    this.colBuf = new Int8Array(this.H);
    this.colOut = new Int8Array(this.H);
  }

  // Line solving to a fixed point on `grid` (changed in place), from the
  // dirty lines given (all of them when the flags are omitted).
  // Returns 'solved' | 'stuck' | 'contradiction' | 'over' (budget spent).
  propagate(grid, rowDirty, colDirty) {
    const { width: W, height: H, rows, cols } = this.p;
    const ls = this.ls;
    const rd = rowDirty ?? new Uint8Array(H).fill(1);
    const cd = colDirty ?? new Uint8Array(W).fill(1);
    for (let more = true; more;) {
      more = false;
      for (let y = 0; y < H; y++) {
        if (!rd[y]) continue;
        rd[y] = 0;
        let unknown = 0;
        for (let x = 0; x < W; x++) {
          this.rowBuf[x] = grid[y * W + x];
          if (this.rowBuf[x] === UNKNOWN) unknown++;
        }
        if (unknown === 0) continue;
        if (++this.budget.work > this.budget.limit) return 'over';
        const r = ls.solve(this.rowBuf, rows[y], this.rowOut);
        if (!r.ok) return 'contradiction';
        for (let x = 0; x < W; x++) {
          if (this.rowOut[x] !== this.rowBuf[x]) {
            grid[y * W + x] = this.rowOut[x];
            cd[x] = 1;
            more = true;
          }
        }
      }
      for (let x = 0; x < W; x++) {
        if (!cd[x]) continue;
        cd[x] = 0;
        let unknown = 0;
        for (let y = 0; y < H; y++) {
          this.colBuf[y] = grid[y * W + x];
          if (this.colBuf[y] === UNKNOWN) unknown++;
        }
        if (unknown === 0) continue;
        if (++this.budget.work > this.budget.limit) return 'over';
        const r = ls.solve(this.colBuf, cols[x], this.colOut);
        if (!r.ok) return 'contradiction';
        for (let y = 0; y < H; y++) {
          if (this.colOut[y] !== this.colBuf[y]) {
            grid[y * W + x] = this.colOut[y];
            rd[y] = 1;
            more = true;
          }
        }
      }
    }
    for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) return 'stuck';
    return verifyPuzzle(this.p, grid) ? 'solved' : 'contradiction';
  }

  // One trial: set `cell` to `value` on a copy and propagate, dirtying
  // only that cell's row and column. Returns the copy and its status.
  trial(grid, cell, value) {
    const { W, H } = this;
    const g = grid.slice();
    g[cell] = value;
    const rd = new Uint8Array(H);
    const cd = new Uint8Array(W);
    rd[(cell / W) | 0] = 1;
    cd[cell % W] = 1;
    const status = this.propagate(g, rd, cd);
    return { grid: g, status };
  }

  // Probing on `grid` (changed in place): every unknown cell tried filled
  // and empty, most constrained lines first; a value that contradicts is
  // ruled out, cells both trials agree on are kept. Passes repeat while
  // they move anything, at most 3 passes.
  probe(grid) {
    const { W, H } = this;
    for (let pass = 0; pass < 3; pass++) {
      // Order the unknown cells by the smaller of their row/column
      // unknown counts, most constrained first. Deterministic: ties keep
      // row-major order.
      const rowN = new Int32Array(H);
      const colN = new Int32Array(W);
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) if (grid[y * W + x] === UNKNOWN) { rowN[y]++; colN[x]++; }
      }
      const cells = [];
      for (let i = 0; i < grid.length; i++) {
        if (grid[i] !== UNKNOWN) continue;
        const y = (i / W) | 0;
        const x = i % W;
        cells.push([Math.min(rowN[y], colN[x]), i]);
      }
      if (cells.length === 0) return 'stuck';
      cells.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
      let moved = false;
      for (const [, cell] of cells) {
        if (grid[cell] !== UNKNOWN) continue;
        if (this.budget.work > this.budget.limit) return 'over';
        const a = this.trial(grid, cell, FILLED);
        if (a.status === 'solved') { grid.set(a.grid); return 'solved'; }
        if (a.status === 'over') return 'over';
        const b = this.trial(grid, cell, EMPTY);
        if (b.status === 'solved') { grid.set(b.grid); return 'solved'; }
        if (b.status === 'over') return 'over';
        if (a.status === 'contradiction' && b.status === 'contradiction') return 'contradiction';
        if (a.status === 'contradiction') { grid.set(b.grid); moved = true; continue; }
        if (b.status === 'contradiction') { grid.set(a.grid); moved = true; continue; }
        let changed = false;
        for (let i = 0; i < grid.length; i++) {
          if (grid[i] === UNKNOWN && a.grid[i] !== UNKNOWN && a.grid[i] === b.grid[i]) {
            grid[i] = a.grid[i];
            changed = true;
          }
        }
        if (changed) {
          moved = true;
          const st = this.propagate(grid);
          if (st !== 'stuck') return st;
        }
      }
      if (!moved) return 'stuck';
    }
    return 'stuck';
  }

  // The line to branch on: the row or column with the fewest unknown
  // cells. Returns { kind, index, placements } or null when its placements
  // are too many to enumerate.
  pickBranchLine(grid) {
    const { W, H, rows, cols } = this.p;
    let best = null;
    for (let y = 0; y < H; y++) {
      let n = 0;
      for (let x = 0; x < W; x++) if (grid[y * W + x] === UNKNOWN) n++;
      if (n > 0 && (!best || n < best.n)) best = { kind: 'row', index: y, n };
    }
    for (let x = 0; x < W; x++) {
      let n = 0;
      for (let y = 0; y < H; y++) if (grid[y * W + x] === UNKNOWN) n++;
      if (n > 0 && (!best || n < best.n)) best = { kind: 'col', index: x, n };
    }
    if (!best) return null;
    let line;
    let clue;
    if (best.kind === 'row') {
      line = this.rowBuf;
      for (let x = 0; x < W; x++) line[x] = grid[best.index * W + x];
      clue = rows[best.index];
    } else {
      line = this.colBuf;
      for (let y = 0; y < H; y++) line[y] = grid[y * W + best.index];
      clue = cols[best.index];
    }
    const placements = this.ls.enumerate(line, clue, BRANCH_CAP);
    if (!placements) return null;
    return { ...best, placements };
  }

  // Fallback branch cell: first unknown cell of the line with the fewest
  // unknown cells.
  branchCell(grid) {
    const { W, H } = this;
    let best = -1;
    let bestCount = Infinity;
    for (let y = 0; y < H; y++) {
      let n = 0;
      let first = -1;
      for (let x = 0; x < W; x++) if (grid[y * W + x] === UNKNOWN) { n++; if (first < 0) first = y * W + x; }
      if (n > 0 && n < bestCount) { bestCount = n; best = first; }
    }
    for (let x = 0; x < W; x++) {
      let n = 0;
      let first = -1;
      for (let y = 0; y < H; y++) if (grid[y * W + x] === UNKNOWN) { n++; if (first < 0) first = y * W + x; }
      if (n > 0 && n < bestCount) { bestCount = n; best = first; }
    }
    return best;
  }

  // Depth-first search from a grid at a fixed point. `rowDirty`/`colDirty`
  // name the lines the last step changed (none at the root call).
  // At shallow depth the search probes as well as branches: probing
  // prunes the tree so hard that it pays for itself on the puzzles that
  // need search at all. Returns a solved grid or null.
  dfs(grid, rowDirty, colDirty, depth) {
    if (this.budget.work > this.budget.limit) return null;
    const st = this.propagate(grid, rowDirty, colDirty);
    if (st === 'solved') return grid;
    if (st !== 'stuck') return null;
    if (depth <= 2) {
      const pr = this.probe(grid);
      if (pr === 'solved') return grid;
      if (pr !== 'stuck') return null;
    }
    const branch = this.pickBranchLine(grid);
    if (branch) {
      const { W, H } = this;
      for (const starts of branch.placements) {
        const g = grid.slice();
        let rd;
        let cd;
        if (branch.kind === 'row') {
          const y = branch.index;
          const clue = this.p.rows[y];
          for (let x = 0; x < W; x++) g[y * W + x] = EMPTY;
          for (let j = 0; j < clue.length; j++) {
            for (let c = 0; c < clue[j]; c++) g[y * W + starts[j] + c] = FILLED;
          }
          rd = new Uint8Array(H);
          rd[y] = 1;
          cd = new Uint8Array(W).fill(1);
        } else {
          const x = branch.index;
          const clue = this.p.cols[x];
          for (let y = 0; y < H; y++) g[y * W + x] = EMPTY;
          for (let j = 0; j < clue.length; j++) {
            for (let c = 0; c < clue[j]; c++) g[(starts[j] + c) * W + x] = FILLED;
          }
          rd = new Uint8Array(H).fill(1);
          cd = new Uint8Array(W);
          cd[x] = 1;
        }
        const r = this.dfs(g, rd, cd, depth + 1);
        if (r) return r;
        if (this.budget.work > this.budget.limit) return null;
      }
      return null;
    }
    const cell = this.branchCell(grid);
    if (cell < 0) return null;
    const { W, H } = this;
    for (const v of [FILLED, EMPTY]) {
      const g = grid.slice();
      g[cell] = v;
      const rd = new Uint8Array(H);
      const cd = new Uint8Array(W);
      rd[(cell / W) | 0] = 1;
      cd[cell % W] = 1;
      const r = this.dfs(g, rd, cd, depth + 1);
      if (r) return r;
      if (this.budget.work > this.budget.limit) return null;
    }
    return null;
  }

  // Solve one puzzle: propagate, probe, then search. Returns
  // { grid, solved, work }.
  solve() {
    const grid = new Int8Array(this.W * this.H);
    const st = this.propagate(grid);
    if (st === 'solved') return { grid, solved: true, work: this.budget.work };
    if (st === 'contradiction' || st === 'over') return { grid, solved: false, work: this.budget.work };
    const pr = this.probe(grid);
    if (pr === 'solved') return { grid, solved: true, work: this.budget.work };
    if (pr === 'contradiction' || pr === 'over') return { grid, solved: false, work: this.budget.work };
    const r = this.dfs(grid, new Uint8Array(this.H), new Uint8Array(this.W), 0);
    if (r) return { grid: r, solved: true, work: this.budget.work };
    return { grid, solved: false, work: this.budget.work };
  }
}

// ---------------------------------------------------------------------------
// Main: one run over the whole set.
// ---------------------------------------------------------------------------
function gridText(p, grid) {
  const out = [];
  for (let y = 0; y < p.height; y++) {
    let row = '';
    for (let x = 0; x < p.width; x++) row += grid[y * p.width + x] === FILLED ? '#' : '.';
    out.push(row);
  }
  return out.join('\n') + '\n';
}

// Work budget in line solves per puzzle, by size: small puzzles need almost
// nothing, the large ones get the most. The whole set stays far inside the
// 60 s wall on this machine, and the budget is counted in work, never time.
// (The practice set's 60-70 grids do not crack even at 3,000,000 line
// solves, so the large budget is set for speed, not for a hope of solving.)
function budgetFor(p) {
  const area = p.width * p.height;
  if (area <= 900) return 20000;
  if (area <= 2600) return 120000;
  return 80000;
}

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
for (const id of readdirSync(I).sort()) {
  const puzzle = parsePuzzle(readFileSync(join(I, id, 'puzzle.txt'), 'utf8'));
  const budget = { work: 0, limit: budgetFor(puzzle) };
  const solver = new Solver(puzzle, budget);
  const { grid } = solver.solve();
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), gridText(puzzle, grid));
}
