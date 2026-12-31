import { generate } from './generator.js';
import { solve, importLimits } from './solver.js';
import { describePuzzle } from './analysis.js';

self.onmessage = ({ data: { params, level } }) => {
  let result;
  if (level) {
    const { player, boxes } = level;
    const sol = solve(level, player, boxes, importLimits);
    result = sol && describePuzzle(level, player, boxes, sol);
  } else {
    let lastPost = -Infinity;
    result = generate(params, ({ attempt }) => {
      const now = performance.now();
      if (now - lastPost > 120) {
        lastPost = now;
        self.postMessage({ type: 'progress', attempt });
      }
    });
  }
  self.postMessage({ type: 'done', result });
};
