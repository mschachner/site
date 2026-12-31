// Move-optimal Sokoban solver.
//
// A* over (box configuration, player position after last push). Edges are
// single pushes; edge cost = player walking distance to the push square + 1.
// Because only pushes change box state and walking between pushes is taken
// at BFS-optimal length, the result is optimal in total *moves*.
//
// The minimum-cost assignment of boxes to distinct goals, ignoring other
// boxes, lower-bounds both pushes and moves. Each push costs at least one.

class MinHeap {
  constructor() {
    this.a = [];
  }
  get size() {
    return this.a.length;
  }
  push(x) {
    const a = this.a;
    a.push(x);
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (a[p].f <= a[i].f) break;
      [a[p], a[i]] = [a[i], a[p]];
      i = p;
    }
  }
  pop() {
    const a = this.a;
    const top = a[0];
    const last = a.pop();
    if (a.length) {
      a[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < a.length && a[l].f < a[m].f) m = l;
        if (r < a.length && a[r].f < a[m].f) m = r;
        if (m === i) break;
        [a[m], a[i]] = [a[i], a[m]];
        i = m;
      }
    }
    return top;
  }
}

// Minimal number of pushes to bring a box from each cell to the nearest
// goal, considering walls only (multi-source reverse BFS from the goals).
// -1 means unreachable (dead square, unless it is a goal).
export function computePushDist(level) {
  const { w, walls, goals } = level;
  const n = walls.length;
  const dist = new Int32Array(n).fill(-1);
  const dirs = [-w, w, -1, 1];
  const q = [];
  for (const g of goals) {
    if (dist[g] === -1) {
      dist[g] = 0;
      q.push(g);
    }
  }
  let head = 0;
  while (head < q.length) {
    const to = q[head++];
    for (const d of dirs) {
      const from = to - d;
      const playerAt = from - d;
      if (walls[from] || walls[playerAt]) continue;
      if (dist[from] === -1) {
        dist[from] = dist[to] + 1;
        q.push(from);
      }
    }
  }
  return dist;
}

// Fixed-length digits in base n. Reserve one digit for the player. Large
// imported boards can exceed the exact integer range even at six boxes.
export function stateKeys(n, count) {
  if (n ** (count + 1) > Number.MAX_SAFE_INTEGER) {
    return { layout: boxes => boxes.join(','), state: (key, at) => key + '|' + at };
  }
  return {
    layout(boxes) {
      let key = 0;
      for (const b of boxes) key = key * n + b;
      return key;
    },
    state: (key, at) => key * n + at,
  };
}

// dp[mask] assigns the first popcount(mask) boxes to exactly these goals.
// Cache per layout across player positions. For large imports keep the
// cheaper nearest-goal bound and avoid exponential allocation.
export function makeHeuristic(level, nearest = computePushDist(level)) {
  const { goals, walls } = level;
  const keys = stateKeys(walls.length, goals.length);
  if (goals.length > 8) {
    function cost(boxes) {
      let sum = 0;
      for (const b of boxes) {
        if (nearest[b] < 0) return Infinity;
        sum += nearest[b];
      }
      return sum;
    }
    return { keys, nearest, matching: false, cost };
  }
  const distances = goals.map(g => computePushDist({ ...level, goals: [g] }));
  const cache = new Map();
  const dp = new Float64Array(1 << goals.length);
  const count = new Uint8Array(dp.length);
  for (let i = 1; i < dp.length; i++) count[i] = count[i >> 1] + (i & 1);
  function cost(boxes, key = keys.layout(boxes)) {
    const known = cache.get(key);
    if (known !== undefined) return known;
    for (let mask = 1; mask < dp.length; mask++) {
      const b = boxes[count[mask] - 1];
      let best = Infinity;
      for (let bits = mask; bits; bits &= bits - 1) {
        const bit = bits & -bits;
        const d = distances[31 - Math.clz32(bit)][b];
        if (d >= 0) best = Math.min(best, dp[mask ^ bit] + d);
      }
      dp[mask] = best;
    }
    const value = dp[dp.length - 1];
    cache.set(key, value);
    return value;
  }
  return { keys, nearest, matching: true, cost };
}

// A filled 2x2 cannot be pushed apart. Only the two squares ahead of
// the push need checking, since the square behind it has just been vacated.
function frozen(dst, d, w, walls, mark, stamp, goals) {
  const a = dst + d;
  if (!walls[a] && mark[a] !== stamp) return false;
  const side = Math.abs(d) === 1 ? w : 1;
  for (let offset = -side; offset <= side; offset += 2 * side) {
    const b = dst + offset, c = a + offset;
    if ((walls[b] || mark[b] === stamp) && (walls[c] || mark[c] === stamp) &&
        (!goals[dst] || (!walls[a] && !goals[a]) ||
         (!walls[b] && !goals[b]) || (!walls[c] && !goals[c]))) return true;
  }
  return false;
}

export const importLimits = { maxNodes: 600000, maxMs: 8000 };

export function solve(level, player, boxes, opts = {}) {
  return search(level, player, boxes, opts).next().value.solution;
}

// Restricted searches distinguish an exhausted frontier (a proof) from a
// budget cut (unknown). Only the public solve() minimizes total moves.
export function probe(level, player, boxes, opts) {
  return search(level, player, boxes, opts, true).next().value;
}

// Only the no-worker fallback needs to suspend a search between UI frames.
export async function solveAsync(level, player, boxes, opts, signal) {
  const it = search(level, player, boxes, opts, false, true);
  while (!signal.aborted) {
    const step = it.next();
    if (step.done) return step.value.solution;
    await new Promise(resolve => setTimeout(resolve));
  }
  return null;
}

function* search(level, player, boxesIn, opts, pushOnly = false, cooperative = false) {
  const deadline = Math.min(opts.deadline ?? Infinity, performance.now() + (opts.maxMs ?? 3000));
  const exhausted = { solution: null, complete: true };
  const cutoff = { solution: null, complete: false };
  const maxNodes = opts.maxNodes ?? 200000;
  if (boxesIn.length !== level.goals.length) return exhausted;
  const { w, walls } = level;
  const n = walls.length;
  const dirs = [-w, w, -1, 1];

  const goalSet = new Uint8Array(n);
  for (const g of level.goals) goalSet[g] = 1;
  const heuristic = opts.heuristic ?? makeHeuristic(level, opts.pushDist);
  const { nearest: pushDist, keys, cost } = heuristic;
  // Without temporary storage the player must finish any box left off
  // goal before switching. This restriction makes the last box relevant.
  function keyOf(layout, at, active) {
    const key = keys.state(layout, at);
    return opts.noStorage ? key + ':' + active : key;
  }
  const solved = (boxes) => {
    for (let i = 0; i < boxes.length; i++) if (!goalSet[boxes[i]]) return false;
    return true;
  };

  const boxes0 = Int32Array.from(boxesIn).sort();
  if (solved(boxes0)) {
    const solution = { moves: 0, pushes: 0, switches: 0, nodes: 0, chain: [] };
    return { complete: true, solution };
  }
  const h0 = cost(boxes0);
  if (h0 === Infinity) return exhausted;

  // Scratch arrays with stamping to avoid reallocation per node.
  const reach = new Int32Array(n);
  const wdist = new Int32Array(n);
  const boxMark = new Int32Array(n);
  const queue = new Int32Array(n);
  let stampId = 0;

  const open = new MinHeap();
  const bestG = new Map();
  const parent = new Map();
  const k0 = keyOf(keys.layout(boxes0), player, -1);
  bestG.set(k0, 0);
  open.push({ f: h0, g: 0, boxes: boxes0, player, key: k0, active: -1 });

  let nodes = 0;
  let slice = performance.now();
  while (open.size) {
    if ((nodes & 63) === 0) {
      if (performance.now() >= deadline) return cutoff;
      if (cooperative && performance.now() - slice >= 10) {
        yield;
        slice = performance.now();
        if (slice >= deadline) return cutoff;
      }
    }
    const cur = open.pop();
    if (cur.g > (bestG.get(cur.key) ?? Infinity)) continue;
    if (solved(cur.boxes)) {
      if (pushOnly) return { complete: true, solution: { pushes: cur.g } };
      // Reconstruct push chain to count pushes and box "switches"
      // (how often the solver has to change which box it works on).
      const chain = [];
      let k = cur.key;
      while (parent.has(k)) {
        const p = parent.get(k);
        chain.push(p);
        k = p.pk;
      }
      chain.reverse();
      let switches = 0;
      for (let i = 1; i < chain.length; i++) {
        if (chain[i].from !== chain[i - 1].to) switches++;
      }
      const solution = {
        moves: cur.g,
        pushes: chain.length,
        switches,
        nodes,
        chain: chain.map(({ from, to }) => ({ from, to })),
      };
      return { complete: true, solution };
    }
    nodes++;
    if (nodes > maxNodes) return cutoff;

    // BFS walking distances from the current player position, boxes solid.
    stampId++;
    const bs = cur.boxes;
    for (let i = 0; i < bs.length; i++) boxMark[bs[i]] = stampId;
    let qh = 0;
    let qt = 0;
    queue[qt++] = cur.player;
    reach[cur.player] = stampId;
    wdist[cur.player] = 0;
    while (qh < qt) {
      const c = queue[qh++];
      const dc = wdist[c];
      for (const d of dirs) {
        const t = c + d;
        if (walls[t] || reach[t] === stampId || boxMark[t] === stampId) continue;
        reach[t] = stampId;
        wdist[t] = dc + 1;
        queue[qt++] = t;
      }
    }

    for (let i = 0; i < bs.length; i++) {
      const b = bs[i];
      if (opts.lockGoals && goalSet[b]) continue;
      if (opts.noStorage && cur.active !== -1 && cur.active !== b) continue;
      for (const d of dirs) {
        const src = b - d;
        const dst = b + d;
        if (reach[src] !== stampId) continue;
        if (walls[dst] || boxMark[dst] === stampId) continue;
        if (pushDist[dst] < 0) continue; // dead square
        if (frozen(dst, d, w, walls, boxMark, stampId, goalSet)) continue;
        const nb = bs.slice();
        nb[i] = dst;
        nb.sort();
        const ng = cur.g + (pushOnly ? 1 : wdist[src] + 1);
        const layout = keys.layout(nb);
        const active = opts.noStorage && !goalSet[dst] ? dst : -1;
        const nkey = keyOf(layout, b, active);
        if (ng >= (bestG.get(nkey) ?? Infinity)) continue;
        const nh = cost(nb, layout);
        if (nh === Infinity) continue;
        bestG.set(nkey, ng);
        if (!pushOnly) parent.set(nkey, { pk: cur.key, from: b, to: dst });
        open.push({ f: ng + nh, g: ng, boxes: nb, player: b, key: nkey, active });
      }
    }
  }
  return exhausted;
}
