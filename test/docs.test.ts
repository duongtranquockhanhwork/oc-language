import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { functionsPage } from '../scripts/write-docs.ts';
import { BUILTINS } from '../src/lang/builtins.ts';
import { Closure } from '../src/lang/callable.ts';
import { DOCS } from '../src/lang/docs.ts';
import { VM } from '../src/lang/vm.ts';
import { runTreeWalker, runVm } from './helpers.ts';

const docs = DOCS.flatMap((group) => group.functions);

/** How many arguments everything built in takes, including what is written in Ốc itself. */
function arities(): Map<string, [min: number, max: number]> {
  const { globals, globalTable } = new VM();
  const found = new Map<string, [number, number]>();
  for (const { name, minArgs, maxArgs } of BUILTINS) found.set(name, [minArgs, maxArgs]);
  globalTable.names.forEach((name, slot) => {
    const value = globals[slot];
    const count = value instanceof Closure ? value.proto.arity : 0;
    found.set(name, [count, count]);
  });
  return found;
}

test('everything built in is documented, once, with the right parameters', () => {
  const documented = docs.map(({ name, params }) => {
    const optional = params.filter((p) => p.endsWith('?')).length;
    const variadic = params.some((p) => p.endsWith('...'));
    return [name, [variadic ? 0 : params.length - optional, variadic ? Infinity : params.length]];
  });
  const actual = [...arities()].map(([name, [min, max]]) => {
    return [name, [max === Infinity ? 0 : min, max]];
  });
  const byName = (a: unknown[], b: unknown[]) => (String(a[0]) < String(b[0]) ? -1 : 1);
  expect(documented.sort(byName)).toEqual(actual.sort(byName));
});

test('docs/functions.md is up to date (npm run docs)', () => {
  const page = readFileSync('docs/functions.md', 'utf8').replaceAll('\r\n', '\n');
  expect(page).toBe(functionsPage());
});

describe('examples in the documentation', () => {
  const examples = docs.flatMap((doc) => doc.examples);
  test.each(examples)('%s', (program, expected) => {
    for (const run of [runVm, runTreeWalker]) {
      const { output, result, error } = run(program, { input: ['An'] });
      expect(error).toBeNull();
      expect(result === 'nil' && expected !== 'nil' ? output.trimEnd() : result).toBe(expected);
    }
  });

  test('every function has one', () => {
    expect(docs.filter((doc) => doc.examples.length === 0)).toEqual([]);
  });
});
