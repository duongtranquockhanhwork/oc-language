import { expect, test } from 'vitest';
import { ReplSession } from '../src/cli/repl.ts';
import { compile } from '../src/lang/compiler.ts';
import { disassemble } from '../src/lang/disassembler.ts';
import { VM } from '../src/lang/vm.ts';

const names = (text: string) => {
  const { main, globalNames } = compile(text);
  return disassemble(main, globalNames).map((i) => `${i.name} ${i.note}`.trim());
};

test('an endless loop only runs for as long as it is allowed to', () => {
  const vm = new VM();
  vm.load('while true { }');
  expect(vm.run(1000)).toBe('ready');
  expect(vm.steps).toBe(1000);
  expect(vm.run(1)).toBe('ready');
  expect(vm.steps).toBe(1001);
});

test('a program can be paused after any instruction', () => {
  const text = `
    fn fib(n) { if n < 2 { return n }
      return fib(n - 1) + fib(n - 2) }
    let xs = sort_by(range(8), fn(x) => -fib(x))
    "\${xs} \${fib(10)}"`;
  const whole = new VM();
  whole.load(text);
  whole.run();
  const paused = new VM();
  paused.load(text);
  while (paused.run(1) === 'ready');
  expect(paused.result).toBe('[7, 6, 5, 4, 3, 1, 2, 0] 55');
  expect(paused.result).toBe(whole.result);
  expect(paused.steps).toBe(whole.steps);
});

test('a program waits for input without losing its place', () => {
  const typed: (string | null)[] = [];
  const asked: string[] = [];
  let output = '';
  const vm = new VM({
    write: (text) => {
      output += text;
    },
    readLine: (prompt) => {
      asked.push(prompt);
      return typed.shift();
    },
  });
  vm.load('let a = input("a? ")\nlet b = input("b? ")\nprint(a, b)');
  expect(vm.run()).toBe('waiting');
  const { steps } = vm;
  expect(vm.run()).toBe('waiting');
  expect(vm.steps).toBe(steps);
  typed.push('one');
  expect(vm.run()).toBe('waiting');
  typed.push(null);
  expect(vm.run()).toBe('done');
  expect(asked).toEqual(['a? ', 'a? ', 'a? ', 'b? ', 'b? ']);
  expect(output).toBe('one nil\n');
});

test('expensive built-ins shorten the time slice', () => {
  const vm = new VM();
  vm.load('while true { range(1000000) }');
  vm.run(100_000);
  expect(vm.steps).toBeLessThan(100);
});

test('the stack is balanced after every statement', () => {
  const vm = new VM();
  vm.load(`
    for i in 0..5 {
      let a = i
      for k, v in {x: 1, y: 2} { if v == 1 { continue }
        let f = fn() => a + v
        if f() > 4 { break } }
      while a > 2 { a -= 1 }
    }
    let end = 0`);
  while (vm.status === 'ready') {
    const { closure, ip } = vm.frame;
    // Between top-level statements nothing but the program's own function may be on the stack.
    if (vm.depth === 1 && closure.proto.spans[ip]!.start >= 250) expect(vm.top).toBeLessThan(3);
    vm.run(1);
  }
  expect(vm.error).toBeNull();
  expect(vm.top).toBe(0);
});

test('expressions made of literals are computed while compiling', () => {
  expect(names('let x = 2 * 3 + 4')).toContain('CONST 10');
  expect(names('let x = 2 * 3 + 4')).not.toContain('MULTIPLY');
  // This one has to fail at run time instead.
  expect(names('let x = 1 / 0')).toContain('DIVIDE');
});

test('minus zero survives constant folding', () => {
  const vm = new VM();
  vm.load('let a = 0\nlet b = -0\n[a, b]');
  vm.run();
  const [a, b] = vm.result as number[];
  expect(Object.is(a, 0)).toBe(true);
  expect(Object.is(b, -0)).toBe(true);
});

test('the interactive session keeps variables and waits for unfinished input', () => {
  let output = '';
  const session = new ReplSession((text) => {
    output += text;
  });
  const enter = (text: string, mayContinue = true) => {
    output = '';
    const finished = session.evaluate(text, mayContinue);
    return finished ? output : '...';
  };
  expect(enter('let x = 20')).toBe('');
  expect(enter('x + 1')).toBe('21\n');
  expect(enter('fn f() {')).toBe('...');
  expect(enter('fn f() {\n return x + nil }')).toBe('');
  expect(enter('"text"')).toBe('"text"\n');
  expect(enter('f()')).toMatch(/input:4:9\n.*\n4 \| {2}return x \+ nil/);
  expect(enter('let x = ')).toBe('...');
  expect(enter('let x = ', false)).toMatch(/expected a value/);
  expect(enter('x')).toBe('20\n');
  // An entry that does not compile must not leave half-declared names behind.
  expect(enter('let map = oops')).toMatch(/'oops' is not defined/);
  expect(enter('map([1], str)')).toBe('["1"]\n');
});
