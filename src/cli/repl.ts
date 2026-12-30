import { createInterface } from 'node:readline';
import { KEYWORDS } from '../lang/lexer.ts';
import { CompileError, renderDiagnostic, Source } from '../lang/source.ts';
import { inspectValue } from '../lang/values.ts';
import { VM } from '../lang/vm.ts';
import { describeFunction, listFunctions, unknownFunction } from './help.ts';
import { LineQueue, ProgramInput } from './lines.ts';

/** Instructions between two looks at the keyboard. This takes a few milliseconds. */
const SLICE = 500_000;

const HELP = `Type a statement or an expression. Variables and functions stay until you leave.

  .help          this text and all functions
  .help name     what a function does
  .exit          leave (or Ctrl+D)

Ctrl+C stops a running program. Tab completes names.
`;

export interface ReplOptions {
  write: (text: string) => void;
  /** Asks for a line of input. Undefined: the user wants to stop the program instead. */
  ask?: (prompt: string) => Promise<string | null | undefined>;
}

/** An interactive session. Variables stay from one entry to the next. */
export class ReplSession {
  private readonly vm: VM;
  private readonly input = new ProgramInput();
  private readonly options: ReplOptions;
  private stopped = false;
  /** Everything that compiled so far, so that errors in earlier functions can quote their line. */
  private history = '';

  constructor(options: ReplOptions) {
    this.options = options;
    this.vm = new VM({ write: options.write, readLine: this.input.readLine });
  }

  /** Runs one entry. Returns false when it is unfinished and `mayContinue` allows more lines. */
  async evaluate(entry: string, mayContinue: boolean): Promise<boolean> {
    const source = new Source(this.history + entry, 'input');
    try {
      // Blanking out earlier entries keeps the positions of this one right.
      this.vm.load(this.history.replace(/[^\n]/g, ' ') + entry);
    } catch (error) {
      if (!(error instanceof CompileError)) throw error;
      const unfinished = error.diagnostics.every((d) => d.unfinished);
      if (unfinished && mayContinue) return false;
      this.print(error.diagnostics.map((d) => renderDiagnostic(d, source)).join('\n\n'));
      return true;
    }
    this.history += `${entry}\n`;
    await this.run();
    if (this.stopped) this.print('stopped');
    else if (this.vm.error) this.print(renderDiagnostic(this.vm.error, source));
    else if (this.vm.result !== null) this.print(inspectValue(this.vm.result));
    return true;
  }

  stop(): void {
    this.stopped = true;
  }

  /** Names that begin with the word at the end of `line`, and that word. */
  complete(line: string): [names: string[], word: string] {
    const word = /[\p{L}_][\p{L}\p{M}\p{N}_]*$/u.exec(line)?.[0] ?? '';
    if (!word) return [[], ''];
    const names = [...KEYWORDS, ...this.vm.globalTable.visibleNames()];
    return [[...new Set(names)].filter((name) => name.startsWith(word)).sort(), word];
  }

  /** Runs in slices, because Ctrl+C only gets through in between. */
  private async run(): Promise<void> {
    this.stopped = false;
    for (;;) {
      const status = this.vm.run(SLICE);
      if (status === 'waiting') {
        const line = await this.options.ask?.(this.input.prompt);
        if (line === undefined) this.stop();
        else this.input.give(line);
      } else if (status === 'ready') await new Promise(setImmediate);
      if (this.stopped || status === 'done' || status === 'failed') return;
    }
  }

  private print(text: string): void {
    this.options.write(`${text}\n`);
  }
}

export async function repl(): Promise<void> {
  const write = (text: string) => void process.stdout.write(text);
  let running = false;
  let pending = '';

  const terminal = createInterface({
    input: process.stdin,
    output: process.stdout,
    completer: (line: string) => session.complete(line),
  });
  const lines = new LineQueue(terminal);
  const ask = (prompt: string) => {
    terminal.setPrompt(prompt);
    terminal.prompt();
    return lines.next();
  };
  const session: ReplSession = new ReplSession({ write, ask });

  terminal.on('SIGINT', () => {
    write('\n');
    if (running) session.stop();
    else if (!pending && !terminal.line) return terminal.close();
    // Empties the line that is being typed.
    terminal.write(null, { ctrl: true, name: 'e' });
    terminal.write(null, { ctrl: true, name: 'u' });
    lines.interrupt();
  });

  write('Ốc interactive session. Type .help for help, .exit to leave.\n');
  for (;;) {
    const line = await ask(pending ? '... ' : 'oc> ');
    if (line === null) break;
    if (line === undefined) {
      pending = '';
      continue;
    }
    const [command, name] = line.trim().split(/\s+/);
    if (!pending && command?.startsWith('.')) {
      if (command === '.exit') break;
      write(`${answer(command, name)}\n`);
      continue;
    }
    running = true;
    const entry = pending + line;
    pending = (await session.evaluate(entry, line !== '')) ? '' : `${entry}\n`;
    running = false;
  }
  terminal.close();
}

function answer(command: string, name: string | undefined): string {
  if (command !== '.help') return `there is no command ${command}, only .help and .exit`;
  if (!name) return `${HELP}\n${listFunctions()}`;
  return describeFunction(name) ?? unknownFunction(name);
}
