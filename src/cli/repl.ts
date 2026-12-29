import { createInterface } from 'node:readline';
import { CompileError, renderDiagnostic, Source } from '../lang/source.ts';
import { inspectValue } from '../lang/values.ts';
import { VM } from '../lang/vm.ts';

/** An interactive session. Variables stay from one entry to the next. */
export class ReplSession {
  private readonly vm: VM;
  private readonly print: (text: string) => void;
  /** Everything that compiled so far, so that errors in earlier functions can quote their line. */
  private history = '';

  constructor(write: (text: string) => void) {
    this.vm = new VM({ write });
    this.print = (text) => write(`${text}\n`);
  }

  /** Runs one entry. Returns false when it is unfinished and `mayContinue` allows more lines. */
  evaluate(entry: string, mayContinue: boolean): boolean {
    const source = new Source(this.history + entry, 'input');
    try {
      // Blanking out earlier entries keeps the positions of this one right.
      this.vm.load(this.history.replace(/[^\n]/g, ' ') + entry);
    } catch (error) {
      if (!(error instanceof CompileError)) throw error;
      const unfinished = error.diagnostics.every((d) => d.message.endsWith('end of the program'));
      if (unfinished && mayContinue) return false;
      this.print(error.diagnostics.map((d) => renderDiagnostic(d, source)).join('\n\n'));
      return true;
    }
    this.history += `${entry}\n`;
    while (this.vm.run() === 'ready');
    if (this.vm.error) this.print(renderDiagnostic(this.vm.error, source));
    else if (this.vm.result !== null) this.print(inspectValue(this.vm.result));
    return true;
  }
}

export function repl(): void {
  const session = new ReplSession((text) => process.stdout.write(text));
  const input = createInterface({ input: process.stdin, output: process.stdout, prompt: 'oc> ' });
  let pending = '';

  console.log('Ốc interactive session. Ctrl+D or .exit to leave.');
  input.prompt();
  input.on('line', (line) => {
    if (line.trim() === '.exit') return input.close();
    const entry = pending + line;
    pending = session.evaluate(entry, line !== '') ? '' : `${entry}\n`;
    input.setPrompt(pending ? '... ' : 'oc> ');
    input.prompt();
  });
  input.on('SIGINT', () => {
    if (!pending) return input.close();
    pending = '';
    process.stdout.write('\n');
    input.setPrompt('oc> ');
    input.prompt();
  });
}
