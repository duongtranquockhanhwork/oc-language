import { expect, test } from 'vitest';
import { generateProgram } from './generator.ts';
import { compileErrors, runTreeWalker, runVm } from './helpers.ts';

const PROGRAMS = Number(process.env.PROGRAMS ?? 1000);
const FIRST_SEED = Number(process.env.SEED ?? 1);

test(`the VM and the tree-walking interpreter agree on ${PROGRAMS} random programs`, () => {
  let failing = 0;
  let instructions = 0;
  for (let seed = FIRST_SEED; seed < FIRST_SEED + PROGRAMS; seed++) {
    const program = generateProgram(seed);
    const about = `SEED=${seed} PROGRAMS=1\n${program}`;
    expect(compileErrors(program), about).toEqual([]);
    const { steps, ...vm } = runVm(program);
    // Output, result, error message, error position and call trace all have to match.
    expect(vm, about).toEqual(runTreeWalker(program));
    instructions += steps;
    if (vm.error) failing++;
  }
  // Guards the test itself: programs must do real work, and both kinds of ending must occur.
  expect(instructions / PROGRAMS).toBeGreaterThan(200);
  expect(failing / PROGRAMS).toBeGreaterThan(0.02);
  expect(failing / PROGRAMS).toBeLessThan(0.5);
  console.log(`${instructions} instructions, ${failing} programs ended in an error`);
}, 300_000);
