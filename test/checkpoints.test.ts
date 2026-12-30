import { expect, test } from 'vitest';
import { type Checkpoint, Checkpoints } from '../src/lang/checkpoints.ts';

const at = (steps: number, size: number): Checkpoint => {
  const nothing = { globals: [], stack: [], frames: [], openUpvalues: [], handlers: [] };
  return { state: { steps, random: 0, ...nothing }, size };
};

/** Saves whenever it is due during a run of `steps`, and returns the steps that are still there. */
function saved(checkpoints: Checkpoints<Checkpoint>, steps: number, size: number): number[] {
  while (checkpoints.next <= steps) checkpoints.add(at(checkpoints.next, size));
  const found = new Set<number>();
  for (let step = steps; step >= 0; step = checkpoints.before(step).state.steps - 1) {
    found.add(checkpoints.before(step).state.steps);
  }
  return [...found].reverse();
}

test('a long run keeps evenly spaced states, but not too many', () => {
  const steps = saved(new Checkpoints(10), 100_000, 1);
  expect(steps[0]).toBe(0);
  expect(steps.length).toBeGreaterThan(30);
  expect(steps.length).toBeLessThanOrEqual(64);
  const distances = new Set(steps.slice(1).map((step, i) => step - steps[i]!));
  expect(distances.size).toBe(1);
});

test('big states are kept in smaller numbers', () => {
  expect(saved(new Checkpoints(10), 1000, 3_000_000)).toHaveLength(2);
  // Even when one alone is too much: without the start there would be nothing to go back to.
  expect(saved(new Checkpoints(10), 1000, 100_000_000)).toEqual([0]);
});
