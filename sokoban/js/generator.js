// Procedural Sokoban level generation.
//
// Pipeline per attempt:
//   1. Carve a room or two linked chambers and place goals.
//   2. Pull boxes backwards. Keep diverse solvable starts.
//   3. Screen for dependencies, verify optimal moves, then rate the board.

import { makeRng, randInt, shuffle, randomSeed } from './rng.js';
import { solve, computePushDist, makeHeuristic, stateKeys } from './solver.js';
import { BANDS, boxOrders, describePuzzle } from './analysis.js';
export { BANDS, rateScore, ratingOf } from './analysis.js';

export const SIZES = {
  s: { w: 9, h: 8, label: 'small' },
  m: { w: 11, h: 9, label: 'medium' },
  l: { w: 13, h: 10, label: 'large' },
  xl: { w: 15, h: 12, label: 'extra large' },
};

export const PROFILES = {
  easy:   { pulls: 15, beam: 14, budget: 3000, maxNodes: 6000, solveMs: 80, minPushes: 6 },
  medium: { pulls: 28, beam: 20, budget: 5000, maxNodes: 12000, solveMs: 130, minPushes: 9 },
  hard:   { pulls: 32, beam: 18, budget: 9000, maxNodes: 12000, solveMs: 110, minPushes: 12 },
  expert: { pulls: 44, beam: 20, budget: 16000, maxNodes: 22000, solveMs: 200, minPushes: 14 },
};

function connected(walls, w, h) {
  const n = w * h;
  let start = -1;
  let floors = 0;
  for (let i = 0; i < n; i++) {
    if (!walls[i]) {
      floors++;
      if (start === -1) start = i;
    }
  }
  if (start === -1) return false;
  const seen = new Uint8Array(n);
  const q = [start];
  seen[start] = 1;
  let count = 0;
  const dirs = [-w, w, -1, 1];
  while (q.length) {
    const c = q.pop();
    count++;
    for (const d of dirs) {
      const t = c + d;
      if (!walls[t] && !seen[t]) {
        seen[t] = 1;
        q.push(t);
      }
    }
  }
  return count === floors;
}

function carve(w, h, rng, density) {
  const n = w * h;
  const walls = new Uint8Array(n).fill(1);
  const idx = (x, y) => y * w + x;
  let x = 1 + randInt(rng, w - 2);
  let y = 1 + randInt(rng, h - 2);
  let floors = 1;
  walls[idx(x, y)] = 0;
  const target = Math.round((w - 2) * (h - 2) * (density + rng() * 0.15));
  const dxs = [0, 0, -1, 1];
  const dys = [-1, 1, 0, 0];
  let dir = randInt(rng, 4);
  let guard = 0;
  while (floors < target && guard++ < 30000) {
    if (rng() < 0.35) dir = randInt(rng, 4);
    const nx = x + dxs[dir];
    const ny = y + dys[dir];
    if (nx < 1 || nx > w - 2 || ny < 1 || ny > h - 2) {
      dir = randInt(rng, 4);
      continue;
    }
    x = nx;
    y = ny;
    const i = idx(x, y);
    if (walls[i]) {
      walls[i] = 0;
      floors++;
    }
  }
  // Break up wide-open areas with pillars (kept only if the floor stays
  // connected).
  const cand = [];
  for (let yy = 2; yy <= h - 3; yy++) {
    for (let xx = 2; xx <= w - 3; xx++) {
      const i = idx(xx, yy);
      if (walls[i]) continue;
      let openArea = true;
      for (let dy = -1; dy <= 1 && openArea; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (walls[idx(xx + dx, yy + dy)]) {
            openArea = false;
            break;
          }
        }
      }
      if (openArea) cand.push(i);
    }
  }
  shuffle(rng, cand);
  for (const i of cand) {
    if (rng() < 0.6) {
      walls[i] = 1;
      if (connected(walls, w, h)) floors--;
      else walls[i] = 0;
    }
  }
  return { walls, floors };
}

// Two rooms with a one-cell doorway, staggered edges and storage niches.
// Transpose the plan on some boards. The doorway has floor on both sides
// so it can carry boxes as well as the player.
function chambers(w, h, rng) {
  const walls = new Uint8Array(w * h).fill(1);
  const transpose = h >= 9 && rng() < 0.4;
  const width = (transpose ? h : w) - 2, height = (transpose ? w : h) - 2;
  const idx = (x, y) => transpose ? x * w + y : y * w + x;
  const split = 4 + randInt(rng, width - 6);
  const door = 2 + randInt(rng, height - 2);
  walls[idx(split, door)] = 0;
  for (const [left, right] of [[1, split - 1], [split + 1, width]]) {
    const depth = Math.min(height - 1, 3 + randInt(rng, 4));
    const top = Math.max(1, Math.min(height - depth + 1, door - 1 - randInt(rng, depth - 2)));
    const bottom = top + depth - 1;
    for (let y = top; y <= bottom; y++) {
      for (let x = left; x <= right; x++) walls[idx(x, y)] = 0;
    }
    const niche = top > 1 && (bottom === height || rng() < 0.5) ? top - 1 : bottom + 1;
    walls[idx(left + randInt(rng, right - left + 1), niche)] = 0;
    if (right - left >= 3 && depth >= 4) {
      const y = door === top + 1 ? bottom - 1 : top + 1;
      walls[idx(left + 1 + randInt(rng, right - left - 1), y)] = 1;
    }
  }
  return { walls, floors: walls.reduce((sum, cell) => sum + 1 - cell, 0) };
}

// Goal cells must allow at least one pull, otherwise the box glued to them
// would never leave during scrambling.
function chooseGoals(level, k, rng) {
  const { w, walls } = level;
  const dirs = [-w, w, -1, 1];
  const opts = [];
  for (let i = 0; i < walls.length; i++) {
    if (walls[i]) continue;
    if (dirs.some((d) => !walls[i + d] && !walls[i + 2 * d])) opts.push(i);
  }
  if (opts.length < k + 2) return null;
  shuffle(rng, opts);
  return opts.slice(0, k);
}

function scramble(level, goals, rng, prof, pushDist, deadline) {
  const { w, walls } = level;
  const n = walls.length;
  const dirs = [-w, w, -1, 1];
  const goalSet = new Uint8Array(n);
  for (const g of goals) goalSet[g] = 1;

  const floors = [];
  for (let i = 0; i < n; i++) if (!walls[i] && !goalSet[i]) floors.push(i);
  if (!floors.length) return [];
  shuffle(rng, floors);

  const reach = new Int32Array(n);
  const boxMark = new Int32Array(n);
  const queue = new Int32Array(n);
  let stampId = 0;

  const flood = (player, boxes) => {
    stampId++;
    for (let i = 0; i < boxes.length; i++) boxMark[boxes[i]] = stampId;
    let qh = 0;
    let qt = 0;
    queue[qt++] = player;
    reach[player] = stampId;
    while (qh < qt) {
      const c = queue[qh++];
      for (const d of dirs) {
        const t = c + d;
        if (walls[t] || boxMark[t] === stampId || reach[t] === stampId) continue;
        reach[t] = stampId;
        queue[qt++] = t;
      }
    }
    return qt;
  };

  // Reward boxes competing for a route or obstructing a narrow passage.
  // Keep this local and cheap. The order search checks actual dependencies.
  const interaction = prof === PROFILES.expert || prof === PROFILES.hard;
  const narrow = new Uint8Array(n);
  for (const c of floors) narrow[c] = (walls[c - w] && walls[c + w]) || (walls[c - 1] && walls[c + 1]);
  function scoreOf(boxes, depth) {
    let score = depth * 0.12 + rng() * 3;
    for (let i = 0; i < boxes.length; i++) {
      const b = boxes[i];
      score += 2 * pushDist[b] - 9 * goalSet[b];
      if (!interaction) continue;
      score += 3 * narrow[b];
      for (let j = 0; j < i; j++) {
        const gap = b - boxes[j];
        if (gap === 1 || gap === w) score += 2;
        if (gap === 2 || gap === 2 * w) {
          const mid = b - gap / 2;
          if (pushDist[mid] >= 0 && pushDist[mid] < Math.min(pushDist[b], pushDist[boxes[j]])) score += 4;
        }
      }
    }
    return score;
  }

  // Region is the smallest reachable cell. Canonicalize in score order,
  // avoiding floods for children which would miss the beam anyway.
  const keys = stateKeys(n, goals.length);
  const visited = new Set();
  function admit(state) {
    const size = flood(state.player, state.boxes);
    let region = state.player;
    for (let i = 0; i < size; i++) region = Math.min(region, queue[i]);
    const key = keys.state(keys.layout(state.boxes), region);
    if (visited.has(key)) return false;
    visited.add(key);
    return true;
  }
  let beam = [];
  const solved = Int32Array.from(goals).sort();
  for (const player of floors) {
    // During this initial scan every flood uses the same box layout.
    if (reach[player]) continue;
    const state = { player, boxes: solved };
    if (admit(state)) beam.push(state);
    if (beam.length === 4) break;
  }
  const starts = [];
  for (let depth = 1; depth <= prof.pulls && performance.now() < deadline; depth++) {
    const children = [];
    const exact = new Set();
    for (const s of beam) {
      flood(s.player, s.boxes);
      for (let i = 0; i < s.boxes.length; i++) {
        const b = s.boxes[i];
        for (const d of dirs) {
          const side = b + d, player = b + 2 * d;
          if (reach[side] !== stampId || walls[player] || boxMark[player] === stampId) continue;
          const boxes = s.boxes.slice();
          boxes[i] = side;
          boxes.sort();
          const key = keys.state(keys.layout(boxes), player);
          if (exact.has(key)) continue;
          exact.add(key);
          children.push({ boxes, player, score: scoreOf(boxes, depth) });
        }
      }
    }
    children.sort((a, b) => b.score - a.score);
    beam = [];
    for (const child of children) {
      if (!admit(child)) continue;
      beam.push(child);
      if (beam.length >= prof.beam) break;
    }
    if (!beam.length) break;
    const top = beam.find(s => s.boxes.every(b => !goalSet[b]));
    if (top && depth >= 6) starts.push(top);
  }
  // Keep a shallower alternative, especially useful if the farthest
  // layout is too costly to solve or too hard for the requested band.
  const picks = [];
  if (prof === PROFILES.easy) starts.sort((a, b) => a.score - b.score);
  else if (prof === PROFILES.medium && goals.length >= 4) {
    starts.sort((a, b) => Math.abs(a.score - 26) - Math.abs(b.score - 26));
  } else starts.sort((a, b) => b.score - a.score);
  for (const state of starts) {
    const boxes = Array.from(state.boxes);
    if (picks.some(p => boxes.filter(b => !p.boxes.includes(b)).length < Math.ceil(boxes.length / 3))) continue;
    const size = flood(state.player, state.boxes);
    picks.push({ boxes, player: queue[randInt(rng, size)] });
    if (picks.length === 3) break;
  }

  return picks;
}

// Austere mode: wall off every floor cell the optimal solution never
// touches. The optimal stays exact — its own cells are all kept, and the
// reduced level admits only a subset of the original's solutions, so no
// shorter one can appear.
function austereWalls(level, player, boxes, chain) {
  const { w, walls } = level;
  const n = walls.length;
  const dirs = [-w, w, -1, 1];
  const used = new Uint8Array(n);
  const prev = new Int32Array(n);
  const boxSet = new Set(boxes);
  let at = player;
  used[at] = 1;
  for (const b of boxes) used[b] = 1;
  for (const { from, to } of chain) {
    const src = from - (to - from); // player pushes from behind the box
    if (at !== src) {
      // shortest walk to the push square, boxes solid; mark its cells
      prev.fill(-2);
      prev[at] = -1;
      const q = [at];
      let head = 0;
      while (head < q.length && prev[src] === -2) {
        const c = q[head++];
        for (const d of dirs) {
          const t = c + d;
          if (walls[t] || boxSet.has(t) || prev[t] !== -2) continue;
          prev[t] = c;
          q.push(t);
        }
      }
      for (let c = src; c !== -1; c = prev[c]) used[c] = 1;
    }
    used[to] = 1;
    boxSet.delete(from);
    boxSet.add(to);
    at = from; // player ends where the box was
  }
  for (let i = 0; i < n; i++) if (!walls[i] && !used[i]) walls[i] = 1;
}

// Generator-as-iterator so callers can drive it synchronously (worker) or
// with yields back to the event loop (main-thread fallback).
export function* generateIter(params) {
  const prof = PROFILES[params.difficulty] ?? PROFILES.medium;
  const band = BANDS[params.difficulty] ?? BANDS.medium;
  const size = SIZES[params.size] ?? SIZES.m;
  const nBoxes = Math.max(1, Math.min(8, params.boxes ?? 3));
  const seed = params.seed ?? randomSeed();
  const rng = makeRng(seed);
  const budget = params.budget ?? prof.budget;
  const { w, h } = size;

  let best = null;
  let bestDist = Infinity;
  const deadline = performance.now() + budget;
  let attempt = 0;
  const demanding = prof === PROFILES.hard || prof === PROFILES.expert;
  const compact = (size === SIZES.xl || size === SIZES.l) && nBoxes >= 4;
  const crowded = size === SIZES.xl && nBoxes >= 5;
  const chamberChance = crowded ? 0.2 : demanding ? 0.5 : 0.25;
  const density = crowded ? 0.24 : compact ? 0.33 : 0.5;
  while (performance.now() < deadline && attempt < 400) {
    attempt++;
    const { walls, floors } = rng() < chamberChance
      ? chambers(w, h, rng) : carve(w, h, rng, density);
    const level = { w, h, walls };
    const goals = floors >= nBoxes * 3 + 4 && chooseGoals(level, nBoxes, rng);
    if (goals) {
      level.goals = goals;
      const nearest = computePushDist(level);
      // Large open boards with many live box squares dominate solve time.
      // Prefer tighter rooms for five or more boxes, sampling open ones too.
      const open = nBoxes >= 5 && nearest.filter(d => d >= 0).length > 33;
      const starts = open && attempt % 8 !== 0 ? [] :
        scramble(level, goals, rng, prof, nearest, deadline);
      for (const { player, boxes } of starts) {
        if (performance.now() >= deadline) break;
        // Usually two witnesses suffice to reject an unconstrained board.
        // Keep occasional fallbacks for settings with few attainable boards.
        const screen = demanding && nBoxes > 1 && attempt % 12 !== 0;
        const orders = boxOrders(level, player, boxes, {
          nearest, deadline, maxOrders: screen ? 2 : undefined,
        });
        if (screen && orders.count > 1) continue;
        if (prof === PROFILES.easy && orders.count === 0 && orders.complete) continue;
        const heuristic = makeHeuristic(level, nearest);
        if (prof === PROFILES.easy && heuristic.cost(boxes) + nBoxes - 1 >= band[1]) continue;
        const sol = solve(level, player, boxes, {
          maxNodes: prof.maxNodes, maxMs: prof.solveMs, deadline, heuristic,
        });
        // Sibling scrambles share most of the same search space.
        if (!sol) break;
        // One-box requests lack dependencies and can be intrinsically
        // below the band. Preserve a playable fallback on small boards.
        if (sol.pushes < (nBoxes === 1 ? 6 : prof.minPushes)) continue;
        let board = level;
        if (params.austere) {
          board = { ...level, walls: walls.slice() };
          austereWalls(board, player, boxes, sol.chain);
        }
        const opts = params.austere ? { deadline } : { deadline, orders, heuristic };
        const cand = describePuzzle(board, player, boxes, sol, opts);
        if (performance.now() >= deadline) break;
        if (cand.score >= band[0] && cand.score < band[1]) return { ...cand, seed, attempts: attempt };
        const distance = Math.max(band[0] - cand.score, cand.score - band[1]);
        if (distance < bestDist) {
          best = cand;
          bestDist = distance;
        }
      }
    }
    yield { attempt };
  }
  return best && { ...best, seed, attempts: attempt };
}

export function generate(params, onProgress) {
  const it = generateIter(params);
  for (;;) {
    const r = it.next();
    if (r.done) return r.value;
    onProgress?.(r.value);
  }
}

export async function generateAsync(params, onProgress, signal) {
  const it = generateIter(params);
  while (!signal?.aborted) {
    const r = it.next();
    if (r.done) return r.value;
    onProgress?.(r.value);
    await new Promise((res) => setTimeout(res));
  }
}
