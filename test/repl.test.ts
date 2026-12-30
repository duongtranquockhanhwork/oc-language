import { beforeEach, expect, test } from 'vitest';
import { ReplSession } from '../src/cli/repl.ts';

let output = '';
let session: ReplSession;
/** What the user types when a program asks. Undefined is Ctrl+C. */
let answers: (string | null | undefined)[] = [];

beforeEach(() => {
  session = new ReplSession({
    write: (text) => {
      output += text;
    },
    ask: async (prompt) => {
      output += prompt;
      return answers.shift();
    },
  });
});

async function enter(text: string, mayContinue = true): Promise<string> {
  output = '';
  const finished = await session.evaluate(text, mayContinue);
  return finished ? output : '...';
}

test('variables and functions stay from one entry to the next', async () => {
  expect(await enter('let x = 20')).toBe('');
  expect(await enter('x + 1')).toBe('21\n');
  expect(await enter('fn f() {\n return x + nil }')).toBe('');
  expect(await enter('"text"')).toBe('"text"\n');
  expect(await enter('f()')).toMatch(/input:4:9\n.*\n4 \| {2}return x \+ nil/);
});

test('an entry can go on over several lines', async () => {
  expect(await enter('fn f() {')).toBe('...');
  expect(await enter('let x = ')).toBe('...');
  expect(await enter('let x = ', false)).toMatch(/expected a value/);
});

test('an entry that does not compile leaves nothing behind', async () => {
  expect(await enter('let map = oops')).toMatch(/'oops' is not defined/);
  expect(await enter('map([1], str)')).toBe('["1"]\n');
});

test('an endless loop can be stopped', async () => {
  await enter('let n = 0');
  const running = enter('while true { n += 1 }');
  setTimeout(() => session.stop(), 20);
  expect(await running).toBe('stopped\n');
  expect(await enter('n > 1000')).toBe('true\n');
});

test('functions outlive the failed program that made them', async () => {
  await enter('let kept = []');
  await enter('fn f() {\n let n = 7\n push(kept, fn() => n)\n fail("oh") }');
  expect(await enter('f()')).toContain('oh');
  expect(await enter('let other = 5\nkept[0]()')).toBe('7\n');
});

test('programs can ask for input', async () => {
  answers = ['An', null, undefined];
  expect(await enter('input("Name: ")')).toBe('Name: "An"\n');
  expect(await enter('input()')).toBe('');
  expect(await enter('input("Name: ")')).toBe('Name: stopped\n');
  expect(await enter('1')).toBe('1\n');
});

test('names are completed', async () => {
  await enter('let starting_point = 1');
  expect(session.complete('print(start')).toEqual([['starting_point', 'starts_with'], 'start']);
  expect(session.complete('1 + ')).toEqual([[], '']);
});
