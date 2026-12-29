import { expect, test } from 'vitest';
import { Debugger } from '../src/lang/debugger.ts';
import { inspectValue, type Value } from '../src/lang/values.ts';

const PROGRAM = `fn square(n) {
  let result = n * n
  return result
}
let total = 0
for i in 1..4 {
  total += square(i)
}
print(total)`;

const line = (d: Debugger) => (d.span ? d.source.position(d.span.start).line : null);

/** Everything a user can see, as text. */
function snapshot(d: Debugger): string {
  const show = (v: unknown) => inspectValue(v as Value);
  return JSON.stringify([
    d.steps,
    d.span,
    d.output,
    d.stackSections().map((s) => [s.fn, s.entries.map((e) => [e.name, show(e.value)])]),
    d.globals().map((v) => [v.name, show(v.value)]),
  ]);
}

test('stepping into, over and out of functions', () => {
  const d = new Debugger(PROGRAM);
  d.step('into');
  expect(line(d)).toBe(5);
  d.step('into');
  d.step('into');
  d.step('into');
  expect(line(d)).toBe(7);
  d.step('into');
  expect(line(d)).toBe(2);
  d.step('over');
  expect(line(d)).toBe(3);
  expect(d.locals().map((v) => [v.name, v.value])).toEqual([
    ['n', 1],
    ['result', 1],
  ]);
  d.step('out');
  expect(line(d)).toBe(6);
  d.step('over');
  expect(line(d)).toBe(7);
  d.step('over');
  expect(line(d)).toBe(6);
  expect(d.globals().find((v) => v.name === 'total')!.value).toBe(5);
});

test('every moment looks the same going backwards as it did going forwards', () => {
  const d = new Debugger(`${PROGRAM}\nprint(random(), clock())`, 42);
  const seen = [snapshot(d)];
  while (!d.finished) {
    d.stepInstruction();
    seen.push(snapshot(d));
  }
  expect(d.output.startsWith('14\n0.')).toBe(true);
  for (let i = seen.length - 1; i > 0; i--) {
    expect(snapshot(d)).toBe(seen[i]);
    d.back();
  }
  expect(d.steps).toBe(0);
});

test('stepping back by statement undoes stepping into', () => {
  const d = new Debugger(PROGRAM);
  const visited = [0];
  while (!d.finished) {
    d.step('into');
    visited.push(d.steps);
  }
  for (const steps of visited.reverse()) {
    expect(d.steps).toBe(steps);
    d.backStatement();
  }
});

test('breakpoints stop the program each time', () => {
  const d = new Debugger(PROGRAM);
  d.setBreakpoints([3]);
  const totals: Value[] = [];
  for (;;) {
    while (d.runSlice(10) && !(line(d) === 3));
    if (d.finished) break;
    totals.push(d.locals()[1]!.value);
  }
  expect(totals).toEqual([1, 4, 9]);
  expect(d.output).toBe('14\n');
});

test('a breakpoint on a line without a statement moves to the next one', () => {
  const d = new Debugger(PROGRAM);
  d.setBreakpoints([1, 4]);
  const stops: (number | null)[] = [];
  while (!d.finished) if (!d.runSlice(1000)) stops.push(line(d));
  expect(stops).toEqual([5, 2, 2, 2, null]);
});

test('the standard library is skipped, but callbacks are not', () => {
  const d = new Debugger('let a = map([1, 2],\n  fn(x) => x + 1)\nprint(a)');
  const lines: (number | null)[] = [];
  while (!d.finished) {
    d.step('into');
    lines.push(line(d));
  }
  expect(lines).toEqual([2, 2, 3, null]);
});

test('captured variables are listed', () => {
  const d = new Debugger('fn f() { let n = 5\n  return fn() {\n    return n } }\nf()()');
  d.setBreakpoints([3]);
  while (d.runSlice(1));
  expect(d.captured()).toEqual([{ name: 'n', value: 5 }]);
});

test('an error leaves the program where it happened', () => {
  const d = new Debugger('let a = [1]\nfn f(i) { return a[i] }\nf(3)');
  while (d.runSlice(100));
  expect(d.machine.error!.message).toContain('outside an array');
  expect(line(d)).toBe(2);
  expect(d.locals()).toEqual([{ name: 'i', value: 3 }]);
});
