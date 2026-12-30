import { describe, expect, test } from 'vitest';
import { type CompileError, renderDiagnostic, Source } from '../src/lang/source.ts';
import { VM } from '../src/lang/vm.ts';
import { compileErrors, runtimeError, runVm } from './helpers.ts';

describe('syntax errors', () => {
  test.each([
    ['let = 5', "1:5 expected a variable name but found '='"],
    ['let x', "1:6 expected '=' but found the end of the program"],
    ['if x = 1 { }', "1:6 expected '{' but found '='"],
    ['print("abc', '1:7 this string is never closed'],
    ['let a = 1 let b = 2', "1:11 expected a new line before 'let'"],
    ['1 + ', '1:5 expected a value but found the end of the program'],
    ['f(1, 2', "1:7 expected ',' or ')' but found the end of the program"],
    ['1 < 2 < 3', '1:7 comparisons cannot be chained'],
    ['1 + 2 = 3', '1:1 this cannot be assigned to'],
    ['let x = 12abc', "1:9 '12abc' is not a valid number or name"],
    ['let x = a && b', "1:11 '&&' is not an operator here"],
    ['let x = 5 @ 3', "1:11 unexpected character '@'"],
    ['let x = 1e999', '1:9 this number is too large'],
    ['"\\q"', "1:2 unknown escape '\\q'"],
    ['"a ${1 2}"', "1:8 expected '}' but found the number 2"],
    ['fn f( { }', "1:7 expected a parameter name but found '{'"],
    ['var x = 1', "1:1 'var' is not a keyword here"],
    ['}', "1:1 this '}' has no matching '{'"],
    ['try { }', "1:8 expected 'catch' but found the end of the program"],
    ['try { } catch (e) { }', "1:15 expected '{' but found '('"],
    ['let x = if true { 1 }', "1:22 expected 'else' but found the end of the program"],
    ['let x = if true { 1; 2 } else { 3 }', "1:20 expected '}' but found ';'"],
  ])('%s', (program, expected) => {
    expect(compileErrors(program)).toEqual([expected]);
  });

  // People who know other languages, or paste from a word processor, will write these.
  test.each([
    ['let x = a && b', "1:11 '&&' is not an operator here"],
    ['if a === 1 { print(a) }', "1:6 '===' is not an operator here"],
    ['let a = 1\na++\nprint(a)', "2:2 '++' is not an operator here"],
    ['let y = x > 3 ? 1 : 2', "1:15 '?' is not an operator here"],
    ['for i in 1...5 { }', "1:11 '...' is not an operator here"],
    ['fn f(a) -> a', "1:9 '->' is not an operator here"],
    ["print('hello')", '1:7 strings need straight double quotes'],
    ['print(“xin chào”)', '1:7 strings need straight double quotes'],
    ['# note\nprint(1)', "1:1 '#' does not start a comment here"],
    ['/* a\nb */\nprint(1)', "1:1 '/*' does not start a comment here"],
    ['for (let i = 0; i < 3; i++) {\n print(i)\n}', "1:5 expected a variable name but found '('"],
    ['print "hello"', '1:7 expected a new line before a string'],
    ['throw "x"', "1:1 'throw' is not a keyword here"],
  ])('%s is reported once', (program, expected) => {
    expect(compileErrors(program)).toEqual([expected]);
  });

  // The position has to be where the mistake is, not where the parser noticed it.
  test.each([
    ['print("abc\nprint(1)\nprint(2)', '1:7 this string is never closed'],
    ['fn f(x) {\n  print("a ${x")\n}\nprint("b")', "2:12 this '${' is never closed"],
    ['fn f(x) {\n  print("a ${g("x)}")\n}\nprint("b")', "2:12 this '${' is never closed"],
    ['fn f() {\n  if true {\n    print(1)\n}\nprint(2)', "2:11 this '{' is never closed"],
    ['fn f() {\n  print(1)\nprint(2)', "1:8 this '{' is never closed"],
  ])('%s points at the missing end', (program, expected) => {
    expect(compileErrors(program)).toEqual([expected]);
  });

  test('all of them are reported at once', () => {
    const program = 'let = 1\nlet ok = 2\nif { }\nprint(ok))\nlet b = ]';
    expect(compileErrors(program).map((e) => e.split(' ')[0])).toEqual([
      '1:5',
      '3:4',
      '4:10',
      '5:9',
    ]);
  });

  test('a broken header does not cause more errors in its block', () => {
    const program = 'if x = 1 {\n  let a = 2\n}\nfor in y { }\nlet z = )';
    expect(compileErrors(program).map((e) => e.split(' ')[0])).toEqual(['1:6', '4:5', '5:9']);
  });

  test('absurd nesting is an error, not a crash', () => {
    const program = `print(${'('.repeat(50_000)}1${')'.repeat(50_000)})`;
    expect(compileErrors(program)).toEqual(['1:1 the program is nested too deeply']);
  });
});

describe('values that are never used', () => {
  test.each([
    ['let a = 1\na == 2\nprint(a)', '2:1 this value is never used'],
    ['let a = 5\nlet b = a\n  - 2\nprint(b)', '3:3 this value is never used'],
    ['fn f() { }\nf\nprint(1)', '2:1 this value is never used'],
    ['fn f() { "text" }', '1:10 this value is never used'],
  ])('%s', (program, expected) => {
    expect(compileErrors(program)).toEqual([expected]);
  });

  test('the last line of a program may be one: it is the result', () => {
    expect(compileErrors('let a = 1\na == 2')).toEqual([]);
  });
});

describe('name errors', () => {
  test.each([
    ['print(cuont)', "1:7 'cuont' is not defined"],
    ['let a = 1\nlet a = 2', "2:5 'a' is already declared"],
    ['fn f(a, a) { }', "1:9 'a' is already declared in this block"],
    ['fn f(a) { let a = 1 }', "1:15 'a' is already declared in this block"],
    ['return 1', "1:1 'return' outside a function"],
    ['break', "1:1 'break' outside a loop"],
    ['while true { let f = fn() { break } }', "1:29 'break' outside a loop"],
    ['print = 1', "1:1 'print' is built in and cannot be changed"],
    ['map = 1', "1:1 'map' is built in and cannot be changed"],
    ['{ let a = 1 }\nprint(a)', "2:7 'a' is not defined"],
    ['fn f() { let a = a }', "1:18 'a' is not defined"],
    ['{ let f = fn(n) => f(n - 1) }', "1:20 'f' does not exist yet at this point"],
    ['try { } catch e { }\nprint(e)', "2:7 'e' is not defined"],
  ])('%s', (program, expected) => {
    expect(compileErrors(program)).toEqual([expected]);
  });
});

describe('runtime errors', () => {
  test.each([
    ['let a = 1\nprint(a + "x")', '2:7 cannot add a number and a string'],
    ['1 / 0', '1:1 division by zero'],
    ['if 1 { }', '1:4 expected true or false, but got a number'],
    ['true and 1', '1:10 expected true or false, but got a number'],
    ['nil < 1', '1:1 cannot compare nil with a number'],
    ['[1][1]', '1:1 index 1 is outside an array of length 1'],
    ['[1][-1]', '1:1 index -1 is outside an array of length 1'],
    ['[1][0.5]', '1:1 an array index must be a whole number, not 0.5'],
    ['{a: 1}.b', '1:1 the map has no key "b"'],
    ['nil.x', '1:1 cannot look up "x" in nil'],
    ['let m = {[[1]]: 1}', '1:9 an array cannot be a map key'],
    ['"abc"[0] = "x"', '1:1 strings cannot be changed in place'],
    ['5()', '1:1 cannot call a number'],
    ['fn f(a) { }\nf()', '2:1 f takes 1 argument, but got 0'],
    ['len()', '1:1 len takes 1 argument, but got 0'],
    ['len(5)', '1:1 len needs a string, an array or a map, but got a number'],
    ['for x in 5 { }', '1:10 cannot loop over a number'],
    ['for x in 0..1.5 { }', '1:10 the end of a range must be a whole number, not 1.5'],
    ['print(a)\nlet a = 1', "1:7 'a' is used before it has a value"],
    ['a += 1\nlet a = 1', "1:1 'a' is used before it has a value"],
    ['assert(1 == 2, "math works")', '1:1 math works'],
    ['fail("stop")', '1:1 stop'],
    ['sort([1, "a"])', '1:1 cannot sort a number with a string'],
    ['pop([])', '1:1 cannot pop from an empty array'],
    ['sqrt(-1)', '1:1 -1 has no square root'],
    ['pow(0, -1)', '1:1 division by zero'],
    ['pow(-8, 0.5)', '1:1 -8 has no power 0.5'],
    ['log(0)', '1:1 0 has no logarithm'],
    ['repeat("a", -1)', '1:1 cannot repeat something -1 times'],
    ['range(1, 5, 0)', '1:1 the step of a range cannot be 0'],
    ['char(-1)', '1:1 there is no character with the code -1'],
    ['random(0)', '1:1 random needs a limit of at least 1'],
    ['let x = if 1 { 2 } else { 3 }', '1:12 expected true or false, but got a number'],
  ])('%s', (program, expected) => {
    expect(runtimeError(program)).toBe(expected);
  });

  test('output before the error is kept', () => {
    expect(runVm('print("before")\nnil()').output).toBe('before\n');
  });

  test('an error inside the standard library points at the call in the program', () => {
    expect(runtimeError('let a = 1\nmap(a, print)')).toBe('2:1 cannot loop over a number (in map)');
  });

  test('an error inside a callback points into the callback', () => {
    const { error, trace } = runVm('map([1], fn(x) => x + nil)');
    expect(error).toBe('1:19 cannot add a number and nil');
    expect(trace).toEqual(['fn', 'map', 'main program']);
  });

  test('endless recursion is stopped', () => {
    expect(runtimeError('fn f() { return f() }\nf()')).toBe(
      '1:17 more than 100 calls inside each other',
    );
  });

  test('sizes are limited, so a short program cannot use up the memory', () => {
    expect(runtimeError('let s = "x"\nwhile true { s += s }')).toMatch(/string is longer/);
    expect(runtimeError('let a = [1]\nwhile true { a = a + a }')).toMatch(
      /more than 1048576 items/,
    );
    expect(runtimeError('range(1e9)')).toMatch(/more than 1048576 items/);
    const replace = 'let s = "x"\nwhile true { s = replace(s, "x", "xx") }';
    expect(runtimeError(replace)).toMatch(/string is longer/);
    expect(runtimeError('repeat("ab", 1e12)')).toMatch(/string is longer/);
    expect(runtimeError('repeat([1, 2], 1e12)')).toMatch(/more than 1048576 items/);
    expect(runtimeError('pad_left("a", 1e12)')).toMatch(/string is longer/);
  });
});

test('an error is shown with its line, a marker, a hint and the calls', () => {
  const text = 'fn half(n) {\n\treturn n / "2"\n}\nprint(half(4))';
  const vm = new VM();
  vm.load(text);
  vm.run();
  expect(renderDiagnostic(vm.error!, new Source(text, 'demo.oc'))).toBe(
    [
      'runtime error: cannot divide a number and a string',
      ' --> demo.oc:2:9',
      '  |',
      '2 | \treturn n / "2"',
      '  | \t       ^^^^^^^',
      '    in half, line 2',
      '    in main program, line 4',
    ].join('\n'),
  );
});

test('typing mistakes get a suggestion', () => {
  const hint = (text: string) => {
    try {
      new VM().load(text);
    } catch (error) {
      return (error as CompileError).diagnostics[0]!.hint;
    }
  };
  expect(hint('let count = 1\nprint(cuont)')).toBe("did you mean 'count'?");
  expect(hint('let x = null')).toBe("did you mean 'nil'?");
  expect(hint('let zebra = 1\nqqqqq')).toBe('declare it first with: let qqqqq = ...');
});

test('hints say what to write instead', () => {
  const hint = (text: string) => {
    try {
      new VM().load(text);
    } catch (error) {
      return (error as CompileError).diagnostics[0]!.hint;
    }
  };
  expect(hint('let a = 1\na == 2\nprint(a)')).toBe("to change a variable, use '='");
  expect(hint('print "hello"')).toBe('to call a function, use parentheses: print(...)');
  expect(hint('let a = [1]\nprint(a[0:1])')).toBe('to take a part, use slice(list, from, to)');
  expect(hint('let x = .5')).toBe('write a digit before the dot: 0.5');
  expect(hint('import math')).toBe('a program is a single file: there are no modules');
});
