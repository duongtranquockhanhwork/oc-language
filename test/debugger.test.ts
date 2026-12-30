import { expect, test } from 'vitest';
import { Debugger } from '../src/lang/debugger.ts';
import { Random } from '../src/lang/random.ts';
import { inspectValue, type Value } from '../src/lang/values.ts';
import { generateProgram } from './generator.ts';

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
    d.captured().map((v) => [v.name, show(v.value)]),
    d.machine.error?.message,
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
  const d = new Debugger(`${PROGRAM}\nprint(random(), clock())`, { seed: 42 });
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

test('random programs look the same from every direction, whatever state was saved', () => {
  const random = new Random(1);
  for (let seed = 1; seed <= 150; seed++) {
    const d = new Debugger(generateProgram(seed), {
      seed,
      checkpointEvery: 1 + Math.floor(random.next() * 40),
    });
    const seen = [snapshot(d)];
    while (!d.finished && seen.length < 3000) {
      d.stepInstruction();
      seen.push(snapshot(d));
    }
    for (let i = 0; i < 40; i++) {
      const target = Math.floor(random.next() * seen.length);
      d.seek(target);
      expect(snapshot(d), `seed ${seed}, step ${target}`).toBe(seen[target]);
    }
  }
});

test('saved states keep connections between values, and loops go on inside them', () => {
  const program = `
let shared = [1]
let both = {a: shared, b: shared}
push(both.a, both)
fn counter() {
  let n = 0
  return [fn() { n += 1 }, fn() => n]
}
let pair = counter()
for x in shared {
  pair[0]()
  if len(shared) < 60 { push(shared, x) }
}
print(both.a == both.b, both.a == shared, shared[1] == both, len(shared), pair[1]())`;
  const d = new Debugger(program, { checkpointEvery: 13 });
  while (d.runSlice(1000));
  const { steps, output } = d;
  expect(output).toBe('true true true 60 60\n');
  for (let target = 0; target < steps; target += 17) {
    d.seek(target);
    while (d.runSlice(1000));
    expect([d.steps, d.output, d.machine.error]).toEqual([steps, output, null]);
  }
});

test('ten steps back take less time than the run they go back over', () => {
  const d = new Debugger('let n = 0\nwhile true { n += 1 }');
  const start = performance.now();
  while (d.steps < 3_000_000) d.runSlice(1_000_000);
  const runTime = performance.now() - start;
  const { steps } = d;
  for (let i = 0; i < 10; i++) d.back();
  expect(d.steps).toBe(steps - 10);
  expect(performance.now() - start - runTime).toBeLessThan(runTime);
});

test('a very long list can be saved without running out of stack', () => {
  const d = new Debugger('let list = nil\nfor i in 0..30000 { list = [i, list] }\nlist[0]');
  while (d.runSlice(10_000));
  d.back();
  while (d.runSlice(10_000));
  expect(d.machine.result).toBe(29_999);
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

test('a breakpoint on the very first statement is visible before anything runs', () => {
  const d = new Debugger('let a = 1\nprint(a)');
  expect(d.atBreakpoint).toBe(false);
  d.setBreakpoints([1]);
  expect([d.steps, d.atBreakpoint]).toEqual([0, true]);
});

test('stepping over a slow function can be done in slices', () => {
  const d = new Debugger('fn slow() { for i in 0..5000 { } }\nslow()\nprint("done")');
  d.step('into');
  expect(line(d)).toBe(2);
  const goOn = d.startStep('over');
  let slices = 1;
  while (!goOn(1000)) slices++;
  expect(slices).toBeGreaterThan(5);
  expect(line(d)).toBe(3);
});

test('input is asked for once and remembered when going back', () => {
  const d = new Debugger('let a = input("first ")\nlet b = input("second ")\nprint(a + b)');
  while (d.runSlice(100));
  expect([d.waitingFor, d.output]).toEqual(['first ', '']);
  d.type('x');
  d.setBreakpoints([3]);
  while (d.runSlice(100));
  expect([d.waitingFor, d.output]).toEqual(['second ', 'first x\n']);
  // Nothing to run while waiting: going back and forth must not get stuck.
  d.back();
  d.seek(1000);
  expect(d.waitingFor).toBe('second ');
  d.type('y');
  while (d.runSlice(100));
  expect([d.atBreakpoint, d.output]).toEqual([true, 'first x\nsecond y\n']);
  while (d.runSlice(100));
  expect([d.finished, d.output]).toEqual([true, 'first x\nsecond y\nxy\n']);
  d.seek(0);
  expect(d.output).toBe('');
  d.setBreakpoints([]);
  while (d.runSlice(100));
  expect(d.output).toBe('first x\nsecond y\nxy\n');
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

test('the call depth is known for every part of a run', () => {
  const d = new Debugger('fn f(n) { if n > 0 { f(n - 1) } }\nf(3)');
  while (d.runSlice(1000));
  const { samples, interval } = d.depthProfile;
  expect(interval).toBe(1);
  // The last instruction ends the program, so there is no moment after it.
  expect(samples).toHaveLength(d.steps);
  expect(samples.filter((depth, i) => depth !== samples[i - 1])).toEqual([
    1, 2, 3, 4, 5, 4, 3, 2, 1,
  ]);
  const { steps } = d;
  d.seek(5);
  while (d.runSlice(1000));
  expect(d.depthProfile.samples).toHaveLength(steps);

  const long = new Debugger('while true { }');
  while (long.steps < 1_000_000) long.runSlice(100_000);
  expect(long.depthProfile.samples.length).toBeLessThan(1024);
  expect(long.depthProfile.next).toBeGreaterThan(1_000_000 - 100_000);
});

test('a program that hoards data is noticed before it freezes the page', () => {
  const d = new Debugger('let list = nil\nwhile true { list = [list] }');
  while (!d.memoryFull) d.runSlice(100_000);
  expect(d.steps).toBeLessThan(10_000_000);
  d.seek(1000);
  expect(d.memoryFull).toBe(false);
});
