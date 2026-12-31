// Difficulty describes the board, independent of the A* implementation and
// which equal-cost solution it happened to return.
import { computePushDist, makeHeuristic, probe, stateKeys } from './solver.js';

export const BANDS = {
  easy: [0, 15],
  medium: [15, 31],
  hard: [31, 50],
  expert: [50, Infinity],
};

export function ratingOf(score) {
  return Object.keys(BANDS).find(name => score < BANDS[name][1]) ?? 'expert';
}

// Try to solve one box at a time. Once we switch, the previous box stays
// parked for good. The active box CAN pass through a goal. Keep original
// box IDs for counting distinct orders, collapsing walks to their region.
// Generated boards never start on goals. Skip ambiguous imports and large
// problems instead of awarding difficulty for an inconclusive search.
export function boxOrders(level, player, boxes, {
  maxNodes = 5000, maxOrders = 12, deadline = Infinity, nearest = computePushDist(level),
} = {}) {
  const { w, walls, goals } = level;
  const k = boxes.length;
  if (k > 8 || boxes.some(b => goals.includes(b))) return { count: null, complete: false };
  const dirs = [-w, w, -1, 1];
  const seen = new Set(), orders = new Set();
  const keys = stateKeys(walls.length, k);
  const stack = [{ bs: boxes, at: player, active: -1, order: 0 }];
  const reach = new Int32Array(walls.length);
  const mark = new Int32Array(walls.length);
  const queue = new Int32Array(walls.length);
  let stamp = 0;
  while (stack.length) {
    if (seen.size >= maxNodes || orders.size >= maxOrders ||
        ((stamp & 63) === 0 && performance.now() >= deadline)) break;
    const { bs, at, active, order } = stack.pop();
    if (bs.every(b => goals.includes(b))) {
      orders.add(order);
      continue;
    }
    stamp++;
    for (const b of bs) mark[b] = stamp;
    let region = at, tail = 1;
    queue[0] = at;
    reach[at] = stamp;
    for (let head = 0; head < tail; head++) {
      const c = queue[head];
      for (const d of dirs) {
        const t = c + d;
        if (walls[t] || mark[t] === stamp || reach[t] === stamp) continue;
        reach[t] = stamp;
        queue[tail++] = t;
        if (t < region) region = t;
      }
    }
    const key = keys.state(keys.layout(bs), region) + ':' + order;
    if (seen.has(key)) continue;
    seen.add(key);
    for (let i = 0; i < k; i++) {
      const b = bs[i];
      if (i !== active && (goals.includes(b) || (active >= 0 && !goals.includes(bs[active])))) continue;
      for (const d of dirs) {
        const dst = b + d;
        if (reach[b - d] !== stamp || nearest[dst] < 0 || mark[dst] === stamp) continue;
        const next = bs.slice();
        next[i] = dst;
        stack.push({ bs: next, at: b, active: i, order: i === active ? order : order * 10 + i + 1 });
      }
    }
  }
  return { count: orders.size, complete: !stack.length };
}

// Each necessity claim uses a counterfactual search. A witness refutes it,
// an empty frontier proves it, and a budget cut leaves it unknown (null).
export function analyze(level, player, boxes, sol, {
  deadline = Infinity, heuristic = makeHeuristic(level), orders,
} = {}) {
  orders ??= boxOrders(level, player, boxes, { deadline, nearest: heuristic.nearest });
  const forced = orders.count > 0 ? false : orders.complete ? true : null;
  const search = options => probe(level, player, boxes, {
    heuristic, maxNodes: 6000, deadline, ...options,
  });
  function necessary(options) {
    const result = search(options);
    return result.complete ? !result.solution : null;
  }
  const lower = heuristic.cost(boxes);
  const minPushes = lower === sol.pushes ? lower : search({}).solution?.pushes ?? null;
  // A known solution without an interruption or goal exit saves a search.
  const onGoal = b => level.goals.includes(b);
  const storage = sol.chain.some(({ from }, i) =>
    i && from !== sol.chain[i - 1].to && !onGoal(sol.chain[i - 1].to));
  const exits = sol.chain.some(({ from }) => onGoal(from));
  return {
    orders, forced, minPushes,
    detours: heuristic.matching && minPushes !== null ? minPushes - lower : null,
    storage: storage && forced !== false ? necessary({ noStorage: true }) : false,
    evacuation: exits ? necessary({ lockGoals: true }) : false,
  };
}

export function rateScore(sol, metrics, count) {
  const { orders, forced, minPushes, detours, storage, evacuation } = metrics;
  let score = (minPushes ?? sol.pushes) + count - 1;
  // On single-box boards the challenge is finding new pushing sides.
  // Count direction changes along the shortest walk in place of dependencies.
  if (count === 1) {
    for (let i = 1; i < sol.chain.length; i++) {
      const a = sol.chain[i - 1], b = sol.chain[i];
      if (a.to - a.from !== b.to - b.from) score += 3;
    }
  }
  if (forced) score += 13;
  else if (orders.complete && orders.count > 0 && count > 1) {
    let permutations = 1;
    for (let i = 2; i <= count; i++) permutations *= i;
    score += Math.min(13, 3 * Math.log2(permutations / orders.count));
    if (orders.count === 1) score += 3;
  }
  if (storage) score += 6;
  if (evacuation) score += 7;
  return score + 2 * Math.min(6, detours ?? 0);
}

export function describePuzzle(level, player, boxes, sol, opts) {
  const metrics = analyze(level, player, boxes, sol, opts);
  const score = rateScore(sol, metrics, boxes.length);
  return {
    ...level, walls: Array.from(level.walls), player, boxes,
    optimal: { moves: sol.moves, pushes: sol.pushes, switches: sol.switches },
    metrics, score, rating: ratingOf(score),
  };
}
