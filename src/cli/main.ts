#!/usr/bin/env node
import { readFileSync, writeSync } from 'node:fs';
import { basename } from 'node:path';
import { parseArgs } from 'node:util';
import { compile, compilePrelude, GlobalTable } from '../lang/compiler.ts';
import { printBytecode } from '../lang/disassembler.ts';
import { parse } from '../lang/parser.ts';
import { CompileError, renderDiagnostic, Source } from '../lang/source.ts';
import { VM } from '../lang/vm.ts';
import { repl } from './repl.ts';

const USAGE = `Usage: oc [command] [file.oc] [options]

  oc                     start an interactive session
  oc run file.oc         run a program ("run" may be left out)
  oc check file.oc       report errors without running
  oc bytecode file.oc    print the compiled bytecode
  oc ast file.oc         print the syntax tree as JSON

Options:
  --max-steps n   stop after n instructions
  --seed n        make random() repeatable
  --time          print the running time and instruction count
  --help          show this text

Exit codes: 0 success, 1 error in the program, 2 wrong usage.`;

const COMMANDS = ['run', 'check', 'bytecode', 'ast'];

function main(): number {
  const { values: options, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      'max-steps': { type: 'string' },
      seed: { type: 'string' },
      time: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (options.help) {
    console.log(USAGE);
    return 0;
  }
  if (positionals.length === 0) {
    repl();
    return 0;
  }
  const command = COMMANDS.includes(positionals[0]!) ? positionals.shift()! : 'run';
  const file = positionals[0];
  if (file === undefined || positionals.length > 1) throw new UsageError('expected one file');

  const maxSteps = numberOption('max-steps', options['max-steps']) ?? Infinity;
  const seed = numberOption('seed', options.seed);
  const source = new Source(readSource(file), basename(file));
  try {
    switch (command) {
      case 'ast': {
        const { program, diagnostics } = parse(source.text);
        if (diagnostics.length > 0) throw new CompileError(diagnostics);
        console.log(JSON.stringify(program, null, 2));
        return 0;
      }
      case 'check':
      case 'bytecode': {
        const globals = new GlobalTable();
        compilePrelude(globals);
        const { main, globalNames } = compile(source.text, { globals });
        console.log(command === 'check' ? 'no errors' : printBytecode(main, globalNames, source));
        return 0;
      }
      default:
        return run(source, maxSteps, seed, options.time ?? false);
    }
  } catch (error) {
    if (!(error instanceof CompileError)) throw error;
    console.error(error.diagnostics.map((d) => renderDiagnostic(d, source)).join('\n\n'));
    return 1;
  }
}

function run(source: Source, maxSteps: number, seed: number | undefined, time: boolean): number {
  const output = new OutputBuffer();
  const vm = new VM({
    write: (text) => output.write(text),
    ...(seed === undefined ? {} : { seed }),
  });
  vm.load(source.text);
  const start = performance.now();
  while (vm.status === 'ready' && vm.steps < maxSteps) vm.run(maxSteps - vm.steps);
  const elapsed = performance.now() - start;
  output.flush();
  if (time) console.error(`${vm.steps} instructions in ${elapsed.toFixed(1)} ms`);
  if (vm.error) {
    console.error(renderDiagnostic(vm.error, source));
    return 1;
  }
  if (vm.status === 'ready') {
    console.error(`stopped after ${vm.steps} instructions (--max-steps)`);
    return 1;
  }
  return 0;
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

function readSource(file: string): string {
  try {
    return readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  } catch (error) {
    throw new UsageError(`cannot read ${file}: ${(error as Error).message}`);
  }
}

try {
  process.exitCode = main();
} catch (error) {
  const isUsage =
    error instanceof UsageError || (error as { code?: string }).code?.startsWith('ERR_PARSE_ARGS');
  if (!isUsage) throw error;
  console.error(`${(error as Error).message}\n\n${USAGE}`);
  process.exitCode = 2;
}
