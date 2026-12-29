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
    ['let x = 5 # 3', "1:11 unexpected character '#'"],
    ['"\\q"', "1:2 unknown escape '\\q'"],
    ['"a ${1 2}"', "1:8 expected '}' but found the number 2"],
    ['fn f( { }', "1:7 expected a parameter name but found '{'"],
    ['var x = 1', "1:1 'var' is not a keyword here"],
  ])('%s', (program, expected) => {
    expect(compileErrors(program)[0]).toBe(expected);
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

describe('name errors', () => {
  test.each([
    ['print(cuont)', "1:7 'cuont' is not defined"],
    ['let a = 1\nlet a = 2', "2:5 'a' is already declared"],
    ['fn f(a, a) { }', "1:9 'a' is already declared in this block"],
    ['fn f(a) { let a = 1 }', "1:15 'a' is already declared in this block"],
    ['return 1', "1:1 'return' outside a function"],
    ['break', "1:1 'break' outside a loop"],
    ['while true { let f = fn() { break } }', "1:29 'break' outside a loop"],
    ['print = 1', "1:1 'print' is a built-in function and cannot be changed"],
    ['{ let a = 1 }\nprint(a)', "2:7 'a' is not defined"],
    ['fn f() { let a = a }', "1:18 'a' is not defined"],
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
    ['{[[1]]: 1}', '1:1 an array cannot be a map key'],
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
  ])('%s', (program, expected) => {
    // A bare map literal cannot start a statement, so every program gets a harmless prefix.
    const text = program.startsWith('{') ? `(${program})` : program;
    const shifted = program.startsWith('{') ? expected.replace(/^1:1/, '1:2') : expected;
    expect(runtimeError(text)).toBe(shifted);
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
    expect(runtimeError(replace)).toMatch(/too long/);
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
