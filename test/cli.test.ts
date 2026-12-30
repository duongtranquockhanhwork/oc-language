import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';

const folder = mkdtempSync(join(tmpdir(), 'oc-'));
afterAll(() => rmSync(folder, { recursive: true }));

interface Result {
  status: number | null;
  stdout: string;
  stderr: string;
}

/** Runs the command line program with `input` as its standard input. */
function oc(args: string[], input = ''): Promise<Result> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['--import', 'tsx', 'src/cli/main.ts', ...args]);
    const result: Result = { status: null, stdout: '', stderr: '' };
    child.stdout.setEncoding('utf8').on('data', (text) => {
      result.stdout += text;
    });
    child.stderr.setEncoding('utf8').on('data', (text) => {
      result.stderr += text;
    });
    child.on('close', (status) => resolve({ ...result, status }));
    child.stdin.end(input);
  });
}

let files = 0;
function program(text: string): string {
  const file = join(folder, `test${++files}.oc`);
  writeFileSync(file, text);
  return file;
}

describe.concurrent('oc', () => {
  test('runs a file', async () => {
    const result = await oc([program('print("xin chào")')]);
    expect(result).toEqual({ status: 0, stdout: 'xin chào\n', stderr: '' });
  });

  test('large output arrives complete', async () => {
    const { stdout } = await oc(['run', program('for i in 0..50000 { print(i) }')]);
    expect(stdout.split('\n').length).toBe(50001);
  });

  test('errors go to stderr and set the exit code', async () => {
    const runtime = await oc([program('print("before")\nprint(1 / 0)')]);
    expect(runtime).toMatchObject({ status: 1, stdout: 'before\n' });
    expect(runtime.stderr).toMatch(/test\d+\.oc:2:7/);
    const check = await oc(['check', program('let a = b')]);
    expect(check).toMatchObject({ status: 1, stdout: '' });
    expect(check.stderr).toContain("'b' is not defined");
    expect((await oc([program('let a = ')])).status).toBe(1);
  });

  test('--max-steps stops an endless loop', async () => {
    const { status, stderr } = await oc(['--max-steps', '1000', program('while true { }')]);
    expect(status).toBe(1);
    expect(stderr).toContain('stopped after 1000 instructions');
  });

  test('prints bytecode', async () => {
    const { stdout } = await oc(['bytecode', program('let a = 1\nprint(a)')]);
    expect(stdout).toMatch(/1 {2}CONST +0 +1\n/);
  });

  test('a program reads its input line by line', async () => {
    const file = program(
      'let line = input("? ")\nwhile line != nil { print(line)\nline = input() }',
    );
    const { stdout } = await oc([file], 'một\nhai\nba');
    expect(stdout).toBe('? một\nhai\nba\n');
  });

  test('the program itself can come from the standard input', async () => {
    expect((await oc([], 'print(1 + 1)\nprint(input())')).stdout).toBe('2\nnil\n');
    expect((await oc(['check', '-'], 'let a = b')).stderr).toContain('input:1:9');
  });

  test('formats files', async () => {
    const messy = program('let  a=1');
    const tidy = program('let a = 1\n');
    const check = await oc(['format', '--check', messy, tidy]);
    expect(check).toEqual({ status: 1, stdout: '', stderr: `${messy} is not formatted\n` });
    const change = await oc(['format', messy, tidy]);
    expect(change).toEqual({ status: 0, stdout: `formatted ${messy}\n`, stderr: '' });
    expect(readFileSync(messy, 'utf8')).toBe('let a = 1\n');
    expect((await oc(['format', '-'], 'f( )')).stdout).toBe('f()\n');
  });

  test('explains functions', async () => {
    expect((await oc(['help'])).stdout).toMatch(/oc run file\.oc[\s\S]*sort_by/);
    expect((await oc(['help', 'round'])).stdout).toContain('round(number, digits?)');
    expect((await oc(['help', 'rond'])).stderr).toContain("did you mean 'round'?");
    expect((await oc(['--version'])).stdout).toMatch(/^\d+\.\d+\.\d+\n$/);
  });

  test('wrong usage gets exit code 2', async () => {
    const wrong = [['missing.oc'], ['--nonsense'], ['--max-steps', 'many', 'a.oc'], ['run']];
    const results = await Promise.all(wrong.map((args) => oc(args)));
    expect(results.map(({ status }) => status)).toEqual([2, 2, 2, 2]);
  });
});
