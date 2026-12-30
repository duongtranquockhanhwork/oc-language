import { readdirSync, readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { format } from '../src/lang/format.ts';
import { lex } from '../src/lang/lexer.ts';
import { parse } from '../src/lang/parser.ts';
import { Random } from '../src/lang/random.ts';
import { CompileError } from '../src/lang/source.ts';
import { generateProgram } from './generator.ts';

/** The syntax tree without positions. */
function tree(text: string): string {
  const { program, diagnostics } = parse(text);
  expect(diagnostics).toEqual([]);
  return JSON.stringify(program, (key, value) =>
    key === 'span' || key === 'header' ? undefined : value,
  );
}

/** Puts more space between the tokens. With `breaks`, also line breaks where they mean nothing. */
function mess(text: string, random: Random, breaks: boolean): string {
  let result = '';
  let end = 0;
  let depth = 0;
  for (const { type, span } of lex(text).tokens) {
    const gap = text.slice(end, span.start);
    const spaces = () => ' '.repeat(Math.floor(random.next() * 4));
    result += gap.includes('\n') ? gap.replaceAll(/\n */g, () => `${spaces()}\n${spaces()}`) : gap;
    result += spaces();
    if (breaks && depth > 0 && random.next() < 0.2) result += '\n';
    if (['(', '[', 'templateStart'].includes(type)) depth++;
    // A body inside parentheses goes back to one statement per line.
    if (type === '{') depth = -Infinity;
    if ([')', ']', 'templateEnd'].includes(type)) depth--;
    result += text.slice(span.start, span.end);
    end = span.end;
  }
  return result;
}

const formatted = (lines: string[]) => format(lines.join('\n')).split('\n').slice(0, -1);

test('the examples are formatted', () => {
  for (const file of readdirSync('examples')) {
    const text = readFileSync(`examples/${file}`, 'utf8').replaceAll('\r\n', '\n');
    expect(format(text), file).toBe(text);
  }
});

test('space is evened out', () => {
  expect(
    formatted([
      'let   m={ a : 1,"b" :[ 1 ,2 ],c:{ } }',
      'print( m . a,m [ "b" ] [0] , "x ${ m.a+1 } y ${m.c}" )',
      'let f=fn  ( x , y )=>- x*- 1- -y',
      'fn   g ( ){ }',
      'if not(f(1,2)<3)and true{g()}else{ return }',
      'for i in 0 .. 3{f (i,i)}',
      'print(- - 1)// done',
    ]),
  ).toEqual([
    'let m = {a: 1, "b": [1, 2], c: {}}',
    'print(m.a, m["b"][0], "x ${m.a + 1} y ${m.c}")',
    'let f = fn(x, y) => -x * -1 - -y',
    'fn g() { }',
    'if not (f(1, 2) < 3) and true { g() } else { return }',
    'for i in 0..3 { f(i, i) }',
    'print(- -1) // done',
  ]);
});

test('lines are indented by what they are inside of', () => {
  expect(
    formatted([
      'print(join(map(range(8), fn(c) {',
      '      // a comment',
      '    if c == 1 { return "Q" }',
      'return "."',
      '    }), " "))',
      'let total = 1 +',
      '2',
      'and_more(',
      '[',
      '1, 2,',
      '3 *',
      '4',
      '],',
      '{a:',
      '1}',
      ')',
      'try {',
      'a()',
      '}',
      '// what if',
      'catch error {',
      'b()',
      '// nothing else',
      '}',
    ]),
  ).toEqual([
    'print(join(map(range(8), fn(c) {',
    '  // a comment',
    '  if c == 1 { return "Q" }',
    '  return "."',
    '}), " "))',
    'let total = 1 +',
    '  2',
    'and_more(',
    '  [',
    '    1, 2,',
    '    3 *',
    '      4',
    '  ],',
    '  {a:',
    '      1}',
    ')',
    'try {',
    '  a()',
    '}',
    '// what if',
    'catch error {',
    '  b()',
    '  // nothing else',
    '}',
  ]);
});

test('a body is on one line, or has its braces on lines of their own', () => {
  expect(formatted(['if a', '{', 'b() }', 'else { c()', '}'])).toEqual([
    'if a {',
    '  b()',
    '}',
    'else {',
    '  c()',
    '}',
  ]);
  expect(formatted(['fn f() { // why', 'if a { b() }}'])).toEqual([
    'fn f() { // why',
    '  if a { b() }',
    '}',
  ]);
});

test('extra blank lines and semicolons go away', () => {
  expect(format('\n\nlet a = 1;\n\n\n\nfn f() {\n\n;a;\n\n}; f(); f();\n\n')).toBe(
    'let a = 1\n\nfn f() {\n  a\n}; f(); f()\n',
  );
  expect(format(' \n')).toBe('');
  expect(format('// only this  \n')).toBe('// only this\n');
});

test('Windows line ends are kept', () => {
  expect(format('if a {\r\nb()   \r\n}')).toBe('if a {\r\n  b()\r\n}\r\n');
});

test('a program with a syntax error is left alone', () => {
  expect(() => format('let a = \nlet b = 1')).toThrow(CompileError);
});

test('random programs keep their meaning and only need formatting once', () => {
  const random = new Random(7);
  for (let seed = 1; seed <= 300; seed++) {
    const text = generateProgram(seed);
    const once = format(text);
    expect(tree(once)).toBe(tree(text));
    expect(format(once)).toBe(once);
    expect(format(mess(text, random, false)), `seed ${seed}`).toBe(once);
    const messy = mess(text, random, true);
    const tidy = format(messy);
    expect(tree(tidy), `seed ${seed}`).toBe(tree(messy));
    expect(format(tidy), `seed ${seed}`).toBe(tidy);
  }
});
