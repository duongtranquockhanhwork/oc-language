import { CompileError, Source } from '../src/lang/source.ts';
import { runTree } from '../src/lang/treewalk.ts';
import { inspectValue } from '../src/lang/values.ts';
import { VM } from '../src/lang/vm.ts';

export const MAX_CALL_DEPTH = 100;

export interface Outcome {
  output: string;
  result: string;
  /** "line:column message", or null. */
  error: string | null;
  /** Names of the active functions when the error happened, innermost first. */
  trace: string[];
}

export interface Options {
  seed?: number;
  /** The lines that `input` returns. */
  input?: string[];
}

export function runVm(text: string, options: Options = {}): Outcome & { steps: number } {
  const { seed = 0, input = [] } = options;
  const lines = [...input];
  let output = '';
  const vm = new VM({
    seed,
    maxCallDepth: MAX_CALL_DEPTH,
    write: (chunk) => {
      output += chunk;
    },
    readLine: (prompt) => {
      output += prompt;
      return lines.shift() ?? null;
    },
  });
  vm.load(text);
  while (vm.run(1_000_000) === 'ready') {
    if (vm.steps > 5_000_000) throw new Error('the program does not end');
  }
  const { error } = vm;
  return {
    output,
    result: inspectValue(vm.result),
    error: error && locate(text, error.span.start, error.message),
    trace: (error?.trace ?? []).map((t) => t.fn),
    steps: vm.steps,
  };
}

export function runTreeWalker(text: string, options: Options = {}): Outcome {
  const { output, result, error } = runTree(text, { ...options, maxCallDepth: MAX_CALL_DEPTH });
  return {
    output,
    result: inspectValue(result),
    error: error && locate(text, error.span.start, error.message),
    trace: (error?.trace ?? []).map((t) => t.fn),
  };
}

/** What a correct program prints, one entry per line. */
export function lines(text: string): string[] {
  const { output, error } = runVm(text);
  if (error) throw new Error(error);
  return output.split('\n').slice(0, -1);
}

export function runtimeError(text: string): string | null {
  return runVm(text).error;
}

export function compileErrors(text: string): string[] {
  try {
    new VM().load(text);
    return [];
  } catch (error) {
    if (!(error instanceof CompileError)) throw error;
    return error.diagnostics.map((d) => locate(text, d.span.start, d.message));
  }
}

function locate(text: string, offset: number, message: string): string {
  const { line, column } = new Source(text).position(offset);
  return `${line}:${column} ${message}`;
}
