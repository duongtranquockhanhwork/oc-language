#!/usr/bin/env node
import { readFileSync, writeFileSync, writeSync } from 'node:fs';
import { basename } from 'node:path';
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import { compile, compilePrelude, GlobalTable } from '../lang/compiler.ts';
import { printBytecode } from '../lang/disassembler.ts';
import { format } from '../lang/format.ts';
import { parse } from '../lang/parser.ts';
import { CompileError, renderDiagnostic, Source } from '../lang/source.ts';
import { VM } from '../lang/vm.ts';
import { describeFunction, listFunctions, unknownFunction } from './help.ts';
import { LineQueue, ProgramInput } from './lines.ts';
import { repl } from './repl.ts';

const USAGE = `Usage: oc [command] [file.oc] [options]

  oc                     start an interactive session
  oc run file.oc         run a program ("run" may be left out)
  oc check file.oc       report errors without running
  oc format file.oc ...  tidy up indentation and spaces
  oc bytecode file.oc    print the compiled bytecode
  oc ast file.oc         print the syntax tree as JSON
  oc help [function]     list the built-in functions, or explain one

A file named - stands for the standard input.

Options:
  --max-steps n   stop after n instructions
  --seed n        make random() repeatable
  --time          print the running time and instruction count
  --check         with format: change nothing, but fail if a file is not tidy
  --version       print the version
  --help          show this text

Exit codes: 0 success, 1 error in the program, 2 wrong usage.`;

const COMMANDS = ['run', 'check', 'format', 'bytecode', 'ast', 'help'];
const STANDARD_INPUT = '-';
/** Instructions between two moments at which the output is shown. This takes a few milliseconds. */
const SLICE = 1_000_000;

async function main(): Promise<number> {
  const { values: options, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      'max-steps': { type: 'string' },
      seed: { type: 'string' },
      time: { type: 'boolean', default: false },
      check: { type: 'boolean', default: false },
      version: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (options.help) return show(USAGE);
  if (options.version) return show(version());
  if (positionals.length === 0) {
    if (process.stdin.isTTY) {
      await repl();
      return 0;
    }
    positionals.push(STANDARD_INPUT);
  }
  const command = COMMANDS.includes(positionals[0]!) ? positionals.shift()! : 'run';
  if (command === 'help') return help(positionals[0]);
  if (command === 'format' && positionals.length > 0) {
    const results = positionals.map((file) => formatFile(file, options.check));
    return Math.max(...(await Promise.all(results)));
  }
  const file = positionals[0];
  if (file === undefined || positionals.length > 1) throw new UsageError('expected one file');

  const maxSteps = numberOption('max-steps', options['max-steps']) ?? Infinity;
  const seed = numberOption('seed', options.seed);
  return withErrors(readSource(file), (source) => {
    switch (command) {
      case 'ast': {
        const { program, diagnostics } = parse(source.text);
        if (diagnostics.length > 0) throw new CompileError(diagnostics);
        return show(JSON.stringify(program, null, 2));
      }
      case 'check':
      case 'bytecode': {
        const globals = new GlobalTable();
        compilePrelude(globals);
        const { main, globalNames } = compile(source.text, { globals });
        return show(command === 'check' ? 'no errors' : printBytecode(main, globalNames, source));
      }
      default:
        return run(source, { maxSteps, seed, time: options.time, input: file !== STANDARD_INPUT });
    }
  });
}

/** Reports a program that does not compile. */
async function withErrors(
  source: Source,
  action: (source: Source) => number | Promise<number>,
): Promise<number> {
  try {
    return await action(source);
  } catch (error) {
    if (!(error instanceof CompileError)) throw error;
    console.error(error.diagnostics.map((d) => renderDiagnostic(d, source)).join('\n\n'));
    return 1;
  }
}

function show(text: string): number {
  console.log(text);
  return 0;
}

function version(): string {
  const file = new URL('../../package.json', import.meta.url);
  return JSON.parse(readFileSync(file, 'utf8')).version;
}

function help(name: string | undefined): number {
  if (name === undefined) return show(`${USAGE}\n\nBuilt-in functions:\n\n${listFunctions()}`);
  const text = describeFunction(name);
  if (!text) throw new UsageError(unknownFunction(name));
  return show(text);
}

function formatFile(file: string, checkOnly: boolean): Promise<number> {
  return withErrors(readSource(file), ({ text }) => {
    const tidy = format(text);
    if (checkOnly) {
      if (tidy === text) return 0;
      console.error(`${file} is not formatted`);
      return 1;
    }
    if (file === STANDARD_INPUT) process.stdout.write(tidy);
    else if (tidy !== text) {
      writeFileSync(file, tidy);
      console.log(`formatted ${file}`);
    }
    return 0;
  });
}

interface RunOptions {
  maxSteps: number;
  seed: number | undefined;
  time: boolean;
  /** False when the standard input was the program itself. */
  input: boolean;
}

async function run(source: Source, { maxSteps, seed, time, input }: RunOptions): Promise<number> {
  const output = new OutputBuffer();
  const typed = new ProgramInput();
  const vm = new VM({
    write: (text) => output.write(text),
    readLine: typed.readLine,
    ...(seed === undefined ? {} : { seed }),
  });
  vm.load(source.text);

  // Opened late, because an open standard input keeps the process from ending.
  let keyboard: { queue: LineQueue; close: () => void } | undefined;
  let elapsed = 0;
  while (vm.status === 'ready' || vm.status === 'waiting') {
    if (vm.steps >= maxSteps) break;
    const start = performance.now();
    vm.run(Math.min(SLICE, maxSteps - vm.steps));
    elapsed += performance.now() - start;
    if (vm.status === 'waiting') {
      output.write(typed.prompt);
      output.flush();
      if (input) keyboard ??= openKeyboard();
      typed.give((await keyboard?.queue.next()) ?? null);
    } else output.flush();
  }
  keyboard?.close();

  if (time) console.error(`${vm.steps} instructions in ${elapsed.toFixed(1)} ms`);
  if (vm.error) {
    console.error(renderDiagnostic(vm.error, source));
    return 1;
  }
  if (vm.status !== 'done') {
    console.error(`stopped after ${vm.steps} instructions (--max-steps)`);
    return 1;
  }
  return 0;
}

function openKeyboard(): { queue: LineQueue; close: () => void } {
  const reader = createInterface({ input: process.stdin });
  return { queue: new LineQueue(reader), close: () => reader.close() };
}

/** Collects output, because one system call per print would dominate the running time. */
class OutputBuffer {
  private text = '';

  write(text: string): void {
    this.text += text;
    if (this.text.length > 1 << 16) this.flush();
  }

  flush(): void {
    let bytes = Buffer.from(this.text);
    this.text = '';
    while (bytes.length > 0) {
      try {
        bytes = bytes.subarray(writeSync(1, bytes));
      } catch (error) {
        const { code } = error as NodeJS.ErrnoException;
        // The reader of a pipe is behind (try again) or gone (nothing left to do).
        if (code === 'EPIPE') process.exit(0);
        if (code !== 'EAGAIN') throw error;
      }
    }
  }
}

class UsageError extends Error {}

function numberOption(name: string, text: string | undefined): number | undefined {
  if (text === undefined) return undefined;
  if (!/^\d+$/.test(text)) throw new UsageError(`--${name} needs a whole number`);
  return Number(text);
}

function readSource(file: string): Source {
  const isInput = file === STANDARD_INPUT;
  try {
    const text = readFileSync(isInput ? 0 : file, 'utf8').replace(/^\uFEFF/, '');
    return new Source(text, isInput ? 'input' : basename(file));
  } catch (error) {
    throw new UsageError(`cannot read ${file}: ${(error as Error).message}`);
  }
}

try {
  process.exitCode = await main();
} catch (error) {
  const isUsage =
    error instanceof UsageError || (error as { code?: string }).code?.startsWith('ERR_PARSE_ARGS');
  if (!isUsage) throw error;
  console.error(`${(error as Error).message}\n\n${USAGE}`);
  process.exitCode = 2;
}
