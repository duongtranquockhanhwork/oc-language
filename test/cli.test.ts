import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';

const folder = mkdtempSync(join(tmpdir(), 'oc-'));
afterAll(() => rmSync(folder, { recursive: true }));

function oc(args: string[], program?: string) {
  const file = join(folder, 'test.oc');
  if (program !== undefined) writeFileSync(file, program);
  const all = [
    '--import',
    'tsx',
    'src/cli/main.ts',
    ...args,
    ...(program === undefined ? [] : [file]),
  ];
  const { status, stdout, stderr } = spawnSync(process.execPath, all, { encoding: 'utf8' });
  return { status, stdout, stderr };
}

test('runs a file', () => {
  expect(oc([], 'print("xin chào")')).toEqual({ status: 0, stdout: 'xin chào\n', stderr: '' });
});

test('large output arrives complete', () => {
  const { stdout } = oc(['run'], 'for i in 0..50000 { print(i) }');
  expect(stdout.split('\n').length).toBe(50001);
});

test('errors go to stderr and set the exit code', () => {
  const runtime = oc([], 'print("before")\nprint(1 / 0)');
  expect(runtime).toMatchObject({ status: 1, stdout: 'before\n' });
  expect(runtime.stderr).toContain('test.oc:2:7');
  expect(oc(['check'], 'let a = b').stderr).toContain("'b' is not defined");
});

test('--max-steps stops an endless loop', () => {
  const { status, stderr } = oc(['--max-steps', '1000'], 'while true { }');
  expect(status).toBe(1);
  expect(stderr).toContain('stopped after 1000 instructions');
});

test('prints bytecode', () => {
  expect(oc(['bytecode'], 'let a = 1\nprint(a)').stdout).toMatch(/1 {2}CONST +0 +1\n/);
});

test('wrong usage gets exit code 2', () => {
  expect(oc(['missing.oc']).status).toBe(2);
  expect(oc(['--nonsense']).status).toBe(2);
  expect(oc(['--max-steps', 'many', 'a.oc']).status).toBe(2);
});
