import { describe, expect, test } from 'vitest';
import { lines, runVm } from './helpers.ts';

/** Each entry is an expression and what `str` makes of it. */
function table(name: string, rows: [string, string][]) {
  describe(name, () => {
    test.each(rows)('%s', (expression, expected) => {
      expect(lines(`print(str(${expression}))`)).toEqual([expected]);
    });
  });
}

table('numbers', [
  ['1 + 2 * 3', '7'],
  ['(1 + 2) * 3', '9'],
  ['10 - 4 - 3', '3'],
  ['7 / 2', '3.5'],
  ['7 % 3', '1'],
  ['-7 % 3', '2'],
  ['7 % -3', '-2'],
  ['-2 * -3', '6'],
  ['- -5', '5'],
  ['1_000_000 + 1', '1000001'],
  ['1.5e3', '1500'],
  ['0.1 + 0.2', '0.30000000000000004'],
  ['round(-2.5)', '-3'],
  ['round(2.4)', '2'],
  ['round(1.005, 2)', '1.01'],
  ['round(-1234.5678, 2)', '-1234.57'],
  ['round(0.0000001, 3)', '0'],
  ['round(1e300, 5)', '1e+300'],
  ['round(12, 5)', '12'],
  ['log(8, 2)', '3'],
  ['log(1)', '0'],
  ['max(3, 9, 4) - min([3, 9, 4])', '6'],
  ['pow(2, 10)', '1024'],
]);

table('logic', [
  ['1 < 2 and 2 < 3', 'true'],
  ['not 1 == 2', 'true'],
  ['true or 1 / 0 == 1', 'true'],
  ['false and 1 / 0 == 1', 'false'],
  ['false or false or true', 'true'],
  ['true or false and false', 'true'],
  ['"a" < "b"', 'true'],
  ['1 == "1"', 'false'],
  ['nil == false', 'false'],
  ['[1] == [1]', 'false'],
  ['equal([1, {a: [2]}], [1, {a: [2]}])', 'true'],
  ['equal([1, {a: [2]}], [1, {a: [3]}])', 'false'],
  ['equal({a: 1, b: 2}, {b: 2, a: 1})', 'true'],
  ['equal({a: nil}, {b: nil})', 'false'],
  ['equal([1], [1, 2])', 'false'],
  ['equal([], {})', 'false'],
  ['equal(print, print)', 'true'],
]);

table('choosing a value', [
  ['if 1 < 2 { "yes" } else { "no" }', 'yes'],
  ['if 1 > 2 { "yes" } else if 1 == 1 { "maybe" } else { "no" }', 'maybe'],
  ['if true { 1 } else { 1 / 0 }', '1'],
  ['1 + if false { 1 } else { 2 } * 3', '7'],
  ['if true { [1, 2] } else { [] }[1]', '2'],
  ['map(range(3), fn(i) => if i == 1 { "#" } else { "." })', '[".", "#", "."]'],
  ['if true { {a: 1} } else { nil }', '{a: 1}'],
]);

table('strings', [
  ['"a" + "b"', 'ab'],
  ['"${1 + 1} and ${"in ${"side"}"}"', '2 and in side'],
  ['"${{a: 1}.a}"', '1'],
  ['"\\${x} \\u{1F40C} \\"q\\""', '${x} 🐌 "q"'],
  ['len("ốc")', '2'],
  ['"hello"[1]', 'e'],
  ['upper("ốc") + lower("ABC") + trim("  x ")', 'ỐCabcx'],
  ['split("a,b,c", ",")', '["a", "b", "c"]'],
  ['join([1, "x", nil], "-")', '1-x-nil'],
  ['replace("banana", "an", "o")', 'booa'],
  ['find("banana", "nan")', '2'],
  ['find("banana", "x")', 'nil'],
  ['slice("banana", -3)', 'ana'],
  ['num(" 42.5 ")', '42.5'],
  ['num("42x")', 'nil'],
  ['num("")', 'nil'],
  ['code("ố") == code(char(7889))', 'true'],
  ['char(128012) + repeat("-", 3)', '🐌---'],
  ['pad_left("7", 3) + pad_right("ab", 4) + "|"', '  7ab  |'],
  ['pad_left("long", 2)', 'long'],
  ['starts_with("ốc sên", "ốc") and ends_with("ốc sên", "sên")', 'true'],
]);

table('arrays', [
  ['[1, "a", nil, [true]]', '[1, "a", nil, [true]]'],
  ['[1] + [2, 3]', '[1, 2, 3]'],
  ['len([1, 2, 3])', '3'],
  ['range(4)', '[0, 1, 2, 3]'],
  ['range(2, 5)', '[2, 3, 4]'],
  ['range(5, 2)', '[]'],
  ['range(5, 2, -1)', '[5, 4, 3]'],
  ['range(0, 10, 4)', '[0, 4, 8]'],
  ['repeat([0, 1], 2)', '[0, 1, 0, 1]'],
  ['repeat([], 5)', '[]'],
  ['slice([1, 2, 3, 4], 1, 3)', '[2, 3]'],
  ['reverse([1, 2, 3])', '[3, 2, 1]'],
  ['sort([10, 9, 1])', '[1, 9, 10]'],
  ['sort(["b", "a"])', '["a", "b"]'],
  ['has([1, 2], 2)', 'true'],
  ['get([1, 2], 9)', 'nil'],
  ['get([nil], 0, "default")', 'nil'],
]);

table('maps', [
  ['{a: 1, "b c": 2, [1 + 1]: 3, 4: 5}', '{a: 1, "b c": 2, 2: 3, 4: 5}'],
  ['{in: 1}.in', '1'],
  ['{a: 1, a: 2}', '{a: 2}'],
  ['keys({b: 1, a: 2})', '["b", "a"]'],
  ['values({b: 1, a: 2})', '[1, 2]'],
  ['has({a: nil}, "a")', 'true'],
  ['get({a: nil}, "a", 5)', 'nil'],
  ['get({}, "a", 5)', '5'],
  ['len({a: 1})', '1'],
]);

table('standard library', [
  ['map([1, 2], fn(x) => x * 2)', '[2, 4]'],
  ['filter(range(6), fn(x) => x % 2 == 0)', '[0, 2, 4]'],
  ['reduce([1, 2, 3], 10, fn(a, b) => a + b)', '16'],
  ['sum([1, 2, 3])', '6'],
  ['any([1, 2], fn(x) => x > 1)', 'true'],
  ['all([], fn(x) => false)', 'true'],
  [
    'sort_by([[2, "a"], [1, "b"], [2, "c"], [1, "d"]], fn(p) => p[0])',
    '[[1, "b"], [1, "d"], [2, "a"], [2, "c"]]',
  ],
  ['sort_by([], fn(x) => x)', '[]'],
  ['type(nil) + type([]) + type(print) + type(fn() => 1)', 'nilarrayfunctionfunction'],
]);

describe('statements', () => {
  test('assignment evaluates its target once', () => {
    const program = `
      let calls = 0
      fn next() { calls += 1
        return 0 }
      let list = [5]
      list[next()] += 2
      let m = {a: {b: 1}}
      m.a.b *= 10
      print(list, calls, m)`;
    expect(lines(program)).toEqual(['[7] 1 {a: {b: 10}}']);
  });

  test('else if', () => {
    const program = `
      for n in [1, 2, 3] {
        if n == 1 { print("one") }
        else if n == 2 { print("two") }
        else { print("many") }
      }`;
    expect(lines(program)).toEqual(['one', 'two', 'many']);
  });

  test('break and continue drop the locals of the loop body', () => {
    const program = `
      fn f() {
        let before = "ok"
        for i in 0..10 {
          let a = i
          if i % 2 == 0 { let b = a
            continue }
          while true { let c = a
            break }
          if i > 4 { let d = a
            break }
          print(a)
        }
        let after = "still"
        return before + " " + after
      }
      print(f())`;
    expect(lines(program)).toEqual(['1', '3', 'ok still']);
  });

  test('loops over every kind of collection', () => {
    const program = `
      for c in "ab" { print(c) }
      for i, c in "ab" { print(i, c) }
      for i, x in [7, 8] { print(i, x) }
      for k in {x: 1} { print(k) }
      for k, v in {x: 1} { print(k, v) }
      for i, n in 5..7 { print(i, n) }`;
    expect(lines(program)).toEqual([
      'a',
      'b',
      '0 a',
      '1 b',
      '0 7',
      '1 8',
      'x',
      'x 1',
      '0 5',
      '1 6',
    ]);
  });

  test('a collection may change while it is looped over', () => {
    const program = `
      let list = [1, 2]
      for x in list { if len(list) < 4 { push(list, x * 10) } }
      print(list)
      let m = {a: 1, b: 2, c: 3}
      for k in m { if k == "a" { remove(m, "b") }
        m[k + k] = 0 }
      print(m)`;
    expect(lines(program)).toEqual(['[1, 2, 10, 20]', '{a: 1, c: 3, aa: 0, cc: 0}']);
  });

  test('a line break ends a statement, except inside parentheses', () => {
    const program = `
      let a = 5
      let b = (5
        - 2)
      let c = a
        + b
      let d = c
      (fn() { print("not a call of c") })()
      print(a, b, c, d); print("same line")`;
    expect(lines(program)).toEqual(['not a call of c', '5 3 8 8', 'same line']);
  });

  test('the value of a program is its last expression', () => {
    expect(runVm('let a = 2\na * 3').result).toBe('6');
    expect(runVm('let a = 2').result).toBe('nil');
    expect(runVm('{a: 1, "b c": 2}').result).toBe('{a: 1, "b c": 2}');
  });
});

describe('try and catch', () => {
  test('the error says what happened, and where', () => {
    const program = `
      try {
        print("before")
        print(1 / 0)
        print("never")
      } catch e { print(e) }
      print("after")`;
    expect(lines(program)).toEqual([
      'before',
      '{message: "division by zero", line: 4, value: nil}',
      'after',
    ]);
  });

  test('fail can carry any value, and an error can be passed on', () => {
    const program = `
      fn check(age) {
        if age < 0 { fail({code: "age", got: age}) }
        return age
      }
      try {
        try { check(-1) } catch e {
          print(e.value.code, e.value.got, e.line)
          fail(e)
        }
      } catch e { print(e.message, "/", e.value.line) }`;
    expect(lines(program)).toEqual(['age -1 3', '{code: "age", got: -1} / 3']);
  });

  test('errors deep inside other functions and the standard library are caught', () => {
    const program = `
      fn deep(n) { if n == 0 { return nil + 1 }
        return deep(n - 1) }
      try { deep(20) } catch e { print(e.message) }
      try { map([1, "a"], fn(x) => x * 2) } catch e { print(e.message) }
      try { map(5, str) } catch e { print(e.message, e.line) }
      fn endless() { return endless() }
      try { endless() } catch e { print(e.message) }`;
    expect(lines(program)).toEqual([
      'cannot add nil and a number',
      'cannot multiply a string and a number',
      'cannot loop over a number (in map) 6',
      'more than 100 calls inside each other',
    ]);
  });

  test('leaving the block early forgets it', () => {
    const program = `
      fn f() { try { return "returned" } catch { return "caught" } }
      print(f())
      for i in 0..3 {
        try {
          if i == 0 { continue }
          if i == 2 { break }
          print("round", i)
        } catch { print("never") }
      }
      try {
        f()
        fail("outer")
      } catch e { print(e.message) }`;
    expect(lines(program)).toEqual(['returned', 'round 1', 'outer']);
  });

  test('an error in the catch block goes to the next one', () => {
    const program = 'try { try { fail("a") } catch { fail("b") } } catch e { print(e.message) }';
    expect(lines(program)).toEqual(['b']);
    expect(runVm('try { fail("a") } catch { fail("b") }').error).toBe('1:27 b');
  });

  test('closures made in the block keep their variables', () => {
    const program = `
      let saved = nil
      fn f() {
        let a = 1
        try {
          let b = 10
          saved = fn() { b += 1
            return a + b }
          a = 2
          fail("stop")
        } catch { a = 3 }
        return a
      }
      print(f(), saved(), saved())`;
    expect(lines(program)).toEqual(['3 14 15']);
  });
});

test('input gives one line after the other, then nil', () => {
  const program = 'let name = input("Name: ")\nprint(name, input(), input())';
  expect(runVm(program, { input: ['An', ''] }).output).toBe('Name: An  nil\n');
});

describe('functions', () => {
  test('global functions can call each other in any order', () => {
    const program = `
      print(even(10))
      fn even(n) { if n == 0 { return true }
        return odd(n - 1) }
      fn odd(n) { if n == 0 { return false }
        return even(n - 1) }`;
    expect(lines(program)).toEqual(['true']);
  });

  test('a local function can call itself', () => {
    const program = `
      fn outer() {
        fn count(n) { if n == 0 { return "done" }
          return count(n - 1) }
        return count(5)
      }
      print(outer())`;
    expect(lines(program)).toEqual(['done']);
  });

  test('closures share the variable, not its value', () => {
    const program = `
      fn counter() {
        let n = 0
        return { up: fn() { n += 1 }, get: fn() => n }
      }
      let a = counter()
      let b = counter()
      a.up()
      a.up()
      b.up()
      print(a.get(), b.get())`;
    expect(lines(program)).toEqual(['2 1']);
  });

  test('a captured variable is shared while its function still runs', () => {
    const program = `
      fn f() {
        let x = 1
        let set = fn(v) { x = v }
        set(5)
        x += 1
        return [x, (fn() => x)()]
      }
      print(f())`;
    expect(lines(program)).toEqual(['[6, 6]']);
  });

  test('each round of a loop has its own variables', () => {
    const program = `
      let fs = []
      for i in 0..3 { let j = i * 10
        push(fs, fn() { j += 1
          return i + j }) }
      print(map(fs, fn(f) => f()), fs[2]())`;
    expect(lines(program)).toEqual(['[1, 12, 23] 24']);
  });

  test('variables are captured through several levels', () => {
    const program = `
      fn a() { let x = 1
        return fn() { let y = 2
          return fn() { x += 1
            y += x
            return x * 100 + y } } }
      let c = a()()
      c()
      print(c())`;
    expect(lines(program)).toEqual(['307']);
  });

  test('a closure sees the variable that was in scope where it was written', () => {
    const program = `
      let x = "outer"
      {
        let show = fn() => x
        let x = "inner"
        print(show(), x)
      }`;
    expect(lines(program)).toEqual(['outer inner']);
  });

  test('user functions hide the standard library, which keeps using its own', () => {
    const program = `
      fn push(a, b) { return "mine" }
      fn map(a) => "mine too"
      print(push(1, 2), map(1), sort_by([2, 1], fn(x) => x))`;
    expect(lines(program)).toEqual(['mine mine too [1, 2]']);
  });
});

test('names can use Vietnamese letters, however they are encoded', () => {
  const name = 'tuổi';
  expect(lines(`let ${name.normalize('NFC')} = 20\nprint(${name.normalize('NFD')})`)).toEqual([
    '20',
  ]);
});

test('values that contain themselves can be printed', () => {
  expect(lines('let a = [1]\npush(a, a)\nprint(a)')).toEqual(['[1, [...]]']);
  const doubling = 'let a = [0]\nfor i in 0..60 { a = [a, a] }\nprint(len(str(a)) < 20000)';
  expect(lines(doubling)).toEqual(['true']);
});

test('random numbers repeat with the same seed', () => {
  const program = 'print(random(), random())';
  expect(runVm(program, { seed: 7 }).output).toBe(runVm(program, { seed: 7 }).output);
  expect(runVm(program, { seed: 7 }).output).not.toBe(runVm(program, { seed: 8 }).output);
});
