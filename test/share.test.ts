import { expect, test } from 'vitest';
import { decodeProgram, encodeProgram } from '../web/src/share.ts';

test('a program survives the trip through a link', async () => {
  const text = 'let ốc = "🐌"\nprint(ốc)';
  const code = await encodeProgram(text);
  expect(code).toMatch(/^[\w-]+$/);
  expect(await decodeProgram(code)).toBe(text);
});

test('damaged and absurdly large links are refused', async () => {
  expect(await decodeProgram('!!!')).toBeNull();
  expect(await decodeProgram('AAAA')).toBeNull();
  expect(await decodeProgram(await encodeProgram('x'.repeat(200_000)))).toBeNull();
});
