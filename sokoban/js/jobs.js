// Each job owns its worker. Cancellation terminates CPU work immediately
// and settles the promise, including if a newer request has replaced it.
import { generateAsync } from './generator.js';
import { solveAsync, importLimits } from './solver.js';
import { describePuzzle } from './analysis.js';
import { randomSeed } from './rng.js';

async function fallback({ level, params }, progress, signal) {
  if (!level) return generateAsync(params, progress, signal);
  const sol = await solveAsync(level, level.player, level.boxes, importLimits, signal);
  if (!sol) return null;
  return describePuzzle(level, level.player, level.boxes, sol, { deadline: performance.now() + 50 });
}

export function startJob(request, background = false) {
  const controller = new AbortController();
  const job = { background };
  job.promise = new Promise(resolve => {
    let worker;
    const finish = result => {
      worker?.terminate();
      worker = null;
      resolve(result);
    };
    job.cancel = () => {
      controller.abort();
      finish(null);
    };
    const progress = data => {
      if (!controller.signal.aborted) job.progress?.(data);
    };
    const recover = () => {
      worker?.terminate();
      worker = null;
      if (controller.signal.aborted || job.background) return finish(null);
      fallback(request, progress, controller.signal).then(finish, err => {
        console.error(err);
        finish(null);
      });
    };
    try {
      worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
      worker.onmessage = ({ data }) => {
        if (data.type === 'progress') progress(data);
        else finish(data.result);
      };
      worker.onerror = recover;
      worker.postMessage(request);
    } catch {
      recover();
    }
  });
  return job;
}

// One slot for the next board. A foreground request can adopt an in-flight
// worker as well as a completed result. Never precompute on the UI thread.
export function createQueue(start = startJob) {
  let next;
  function key({ difficulty, size, boxes, austere }) {
    return [difficulty, size, boxes, !!austere].join('|');
  }
  function clear() {
    next?.job.cancel();
    next = null;
  }
  function schedule(params, background) {
    return start({ params: { ...params, seed: randomSeed() } }, background);
  }
  return {
    clear,
    preload(params) {
      if (next?.key === key(params)) return;
      clear();
      const job = schedule(params, true);
      next = { key: key(params), job };
      job.promise.then(result => {
        if (!result && next?.job === job) next = null;
      });
    },
    take(params, progress) {
      if (next?.key !== key(params)) clear();
      const job = next?.job ?? schedule(params, false);
      next = null;
      job.background = false;
      job.progress = progress;
      return job;
    },
  };
}
