import { readdirSync, readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { runTreeWalker, runVm } from './helpers.ts';

const examples = readdirSync('examples').map((file) => file.replace('.oc', ''));

/** What the user types, for the examples that ask. */
const INPUT: Record<string, string[]> = { '9-guess': ['50', 'seven', '12', '27'] };

test.each(examples)('%s prints what it should', (name) => {
  const program = readFileSync(`examples/${name}.oc`, 'utf8');
  const expected = readFileSync(`test/expected/${name}.txt`, 'utf8');
  const options = { input: INPUT[name] ?? [] };
  expect(runVm(program, options)).toMatchObject({ output: expected, error: null });
  expect(runTreeWalker(program, options).output).toBe(expected);
});
