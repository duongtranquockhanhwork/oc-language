import type { FunctionProto } from './bytecode.ts';
import { localName } from './disassembler.ts';
import { LoopCursor } from './operators.ts';
import { Source, type Span } from './source.ts';
import type { Value } from './values.ts';
import { type Frame, type StackValue, VM } from './vm.ts';

/** Output beyond this many characters stops the program: a page cannot show it anyway. */
const MAX_OUTPUT = 200_000;

export interface StackEntry {
  /** Name of the variable in this slot, or '' for a value that is part of a calculation. */
  name: string;
  value: StackValue;
}

export interface StackSection {
  fn: string;
  entries: StackEntry[];
}

export interface Variable {
  name: string;
  value: Value;
}

/**
 * Runs a program under control: one instruction or one statement at a time, forwards or backwards.
 *
 * Going back does not undo anything. The VM is deterministic once the random seed and the clock are
 * fixed, so "back to step 500" means: start again and run 500 instructions.
 */
export class Debugger {
  readonly source: Source;
  private breakpoints: ReadonlySet<number> = new Set();
  /** Lines on which a statement starts, in ascending order. */
  private statementLines: number[] = [];
  output = '';
  private vm!: VM;
  private readonly seed: number;
  /** Clock readings of the first run, handed out again in later runs. */
  private readonly clockLog: number[] = [];
  private clockReads = 0;

  /** Throws a CompileError when the program does not compile. */
  constructor(text: string, seed = Math.floor(Math.random() * 2 ** 32)) {
    this.source = new Source(text);
    this.seed = seed;
    this.restart();
  }

  get machine(): VM {
    return this.vm;
  }

  get steps(): number {
    return this.vm.steps;
  }

  get finished(): boolean {
    return this.vm.status !== 'ready';
  }

  /** The source that the next instruction, or the error, comes from. Null once the program ends. */
  get span(): Span | null {
    if (this.vm.error) return this.vm.error.span;
    if (this.finished) return null;
    const frame = this.userFrame();
    // Below a call into the standard library, `ip` already points past the call.
    const ip = frame === this.vm.frame ? frame.ip : frame.ip - 1;
    return frame.closure.proto.spans[ip]!;
  }

  /** A breakpoint on a line without a statement, such as a comment, moves to the next one. */
  setBreakpoints(lines: number[]): void {
    const moved = lines.map((line) => this.statementLines.find((other) => other >= line) ?? line);
    this.breakpoints = new Set(moved);
  }

  private findStatementLines(proto: FunctionProto): number[] {
    const lines = [...proto.statements].map(
      (ip) => this.source.position(proto.spans[ip]!.start).line,
    );
    return [...lines, ...proto.protos.flatMap((inner) => this.findStatementLines(inner))];
  }

  // Moving forwards

  /** Runs one time slice. Returns false when there is nothing left to run. */
  runSlice(maxInstructions: number): boolean {
    if (this.breakpoints.size === 0) {
      this.vm.run(maxInstructions);
      return !this.finished;
    }
    for (let i = 0; i < maxInstructions && !this.finished; i++) {
      this.vm.run(1);
      if (this.atBreakpoint()) return false;
    }
    return !this.finished;
  }

  stepInstruction(): void {
    this.vm.run(1);
  }

  /**
   * Runs to the start of the next statement of the user's program, up to `limit` instructions.
   * 'into' stops anywhere, 'over' does not stop inside functions it calls, 'out' runs until the
   * current function has returned. Returns false when the limit was reached first.
   */
  step(mode: 'into' | 'over' | 'out', limit = 5_000_000): boolean {
    const { depth } = this.vm;
    const deepest = mode === 'into' ? Infinity : mode === 'over' ? depth : depth - 1;
    for (let i = 0; i < limit && !this.finished; i++) {
      this.vm.run(1);
      if (this.atBreakpoint()) return true;
      if (this.vm.depth <= deepest && this.atStatement()) return true;
    }
    return this.finished;
  }

  // Moving to any point in time

  /** Goes to the moment after `target` instructions. */
  seek(target: number): void {
    if (target < this.steps) this.restart();
    this.runTo(target);
  }

  back(): void {
    this.seek(Math.max(0, this.steps - 1));
  }

  /** Goes back to the start of the previous statement. */
  backStatement(): void {
    const now = this.steps;
    // Watching every instruction is slow, so only the last few are watched, and more if needed.
    for (let window = 1000; ; window *= 100) {
      const from = Math.max(0, now - window);
      this.seek(from);
      let previous = -1;
      while (this.steps < now) {
        if (this.atStatement()) previous = this.steps;
        this.vm.run(1);
      }
      if (previous >= 0 || from === 0) return this.seek(Math.max(0, previous));
    }
  }

  private runTo(target: number): void {
    while (this.steps < target && !this.finished) this.vm.run(target - this.steps);
  }

  private restart(): void {
    this.output = '';
    this.clockReads = 0;
    this.vm = new VM({
      seed: this.seed,
      write: (text) => {
        this.output += text;
      },
      clock: () => {
        if (this.clockReads === this.clockLog.length) this.clockLog.push(performance.now() / 1000);
        return this.clockLog[this.clockReads++]!;
      },
    });
    const { main } = this.vm.load(this.source.text);
    this.statementLines = this.findStatementLines(main).sort((a, b) => a - b);
  }

  get outputFull(): boolean {
    return this.output.length > MAX_OUTPUT;
  }

  // Looking around

  private atStatement(): boolean {
    if (this.finished) return false;
    const { closure, ip } = this.vm.frame;
    return !closure.proto.isPrelude && closure.proto.statements.has(ip);
  }

  private atBreakpoint(): boolean {
    if (this.breakpoints.size === 0 || !this.atStatement()) return false;
    const { closure, ip } = this.vm.frame;
    return this.breakpoints.has(this.source.position(closure.proto.spans[ip]!.start).line);
  }

  /** The innermost call that runs the user's code rather than the standard library. */
  private userFrame(): Frame {
    const active = this.vm.frames.slice(0, this.vm.depth);
    return active.findLast((frame) => !frame.closure.proto.isPrelude)!;
  }

  /** The value stack, split by function call. */
  stackSections(): StackSection[] {
    const { vm } = this;
    return vm.frames.slice(0, vm.depth).map((frame, i) => {
      const next = vm.frames[i + 1];
      const end = i + 1 < vm.depth ? next!.base - 1 : vm.top;
      const { proto } = frame.closure;
      const entries = vm.stack.slice(frame.base, end).map((value, slot) => {
        return { name: localName(proto, slot, frame.ip), value };
      });
      return { fn: proto.name ?? 'fn', entries };
    });
  }

  globals(): Variable[] {
    const { globalTable, globals } = this.vm;
    return globalTable.userNames.flatMap((name) => {
      const value = globals[globalTable.resolve(name)!];
      return value === undefined ? [] : [{ name, value }];
    });
  }

  /** Variables of the current function, inner blocks last. */
  locals(): Variable[] {
    if (this.vm.depth === 0) return [];
    const frame = this.vm.frame;
    const { locals } = frame.closure.proto;
    return locals.flatMap(({ name, slot, from, to }) => {
      const position = frame.base + slot;
      const live = from <= frame.ip && frame.ip < to && position < this.vm.top;
      const value = this.vm.stack[position]!;
      return live && !(value instanceof LoopCursor) ? [{ name, value }] : [];
    });
  }

  /** Variables the current function captured from the functions around it. */
  captured(): Variable[] {
    if (this.vm.depth === 0) return [];
    const { closure } = this.vm.frame;
    return closure.upvalues.map((upvalue, i) => ({
      name: closure.proto.captures[i]!.name,
      value: upvalue.open ? (this.vm.stack[upvalue.slot] as Value) : upvalue.value,
    }));
  }
}
