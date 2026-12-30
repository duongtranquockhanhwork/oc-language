import type { Interface } from 'node:readline';

/** Hands out typed lines one at a time, however fast they come in. */
export class LineQueue {
  private readonly lines: string[] = [];
  private closed = false;
  private deliver: ((line: string | null | undefined) => void) | null = null;

  constructor(source: Interface) {
    source.on('line', (line) => {
      if (this.deliver) this.settle(line);
      else this.lines.push(line);
    });
    source.on('close', () => {
      this.closed = true;
      this.settle(null);
    });
  }

  /** The next line. Null: there will be no more. Undefined: `interrupt` was called. */
  next(): Promise<string | null | undefined> {
    const line = this.lines.shift();
    if (line !== undefined) return Promise.resolve(line);
    if (this.closed) return Promise.resolve(null);
    return new Promise((resolve) => {
      this.deliver = resolve;
    });
  }

  interrupt(): void {
    this.settle(undefined);
  }

  private settle(line: string | null | undefined): void {
    this.deliver?.(line);
    this.deliver = null;
  }
}

/** Connects the `input` of a program with lines that arrive while it waits. */
export class ProgramInput {
  /** What the program asked last. */
  prompt = '';
  private readonly typed: (string | null)[] = [];

  readonly readLine = (prompt: string): string | null | undefined => {
    this.prompt = prompt;
    return this.typed.shift();
  };

  give(line: string | null): void {
    this.typed.push(line);
  }
}
