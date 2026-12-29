import { readdirSync, readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { runTreeWalker, runVm } from './helpers.ts';

const examples = readdirSync('examples').map((file) => file.replace('.oc', ''));

test.each(examples)('%s prints what it should', (name) => {
  const program = readFileSync(`examples/${name}.oc`, 'utf8');
  const expected = readFileSync(`test/expected/${name}.txt`, 'utf8');
  expect(runVm(program)).toMatchObject({ output: expected, error: null });
  expect(runTreeWalker(program).output).toBe(expected);
});
