import type { CompiledProgram, FunctionProto } from './bytecode.ts';
import {
  type Checkpoint,
  Checkpoints,
  copyState,
  MAX_STATE_SIZE,
  StateTooBig,
} from './checkpoints.ts';
import { DepthProfile } from './depth-profile.ts';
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

export type StepMode = 'into' | 'over' | 'out';

export interface DebuggerOptions {
  seed?: number;
  /** Instructions between two saved states, for tests. */
  checkpointEvery?: number;
}

/** What has to be put back besides the machine itself. */
interface SavedMoment extends Checkpoint {
  outputLength: number;
  clockReads: number;
  linesRead: number;
}

/**
 * Runs a program under control: one instruction or one statement at a time, forwards or backwards.
 *
 * Going back does not undo anything. Once the random seed, the clock and the input are fixed, a
 * program does exactly the same every time. So "back to step 5,000,000" means: put back the last
 * state that was saved before it, and run the rest again.
 */
export class Debugger {
  readonly source: Source;
  readonly program: CompiledProgram;
  /** How deep the calls went over the whole run so far. */
  readonly depthProfile = new DepthProfile();
  /** Set when the program holds more data than can be saved for going back. */
  memoryFull = false;
  private readonly vm: VM;
  private readonly checkpoints: Checkpoints<SavedMoment>;
  private breakpoints: ReadonlySet<number> = new Set();
  /** Lines on which a statement starts, in ascending order. */
  private readonly statementLines: number[];

  // What the first pass through the program saw. Later passes get the same again.
  private outputLog = '';
  private outputLength = 0;
  private readonly clockLog: number[] = [];
  private clockReads = 0;
  private readonly inputLog: (string | null)[] = [];
  private linesRead = 0;
  private question = '';

  /** Throws a CompileError when the program does not compile. */
  constructor(text: string, options: DebuggerOptions = {}) {
    this.source = new Source(text);
    this.checkpoints = new Checkpoints(options.checkpointEvery);
    this.vm = new VM({
      seed: options.seed ?? Math.floor(Math.random() * 2 ** 32),
      write: (text) => this.write(text),
      readLine: (prompt) => {
        const line = this.inputLog[this.linesRead];
        this.question = line === undefined ? prompt : '';
        if (line === undefined) return undefined;
        this.linesRead++;
        // A terminal shows what is typed, so the output does too.
        this.write(`${prompt}${line ?? ''}\n`);
        return line;
      },
      clock: () => {
        if (this.clockReads === this.clockLog.length) this.clockLog.push(performance.now() / 1000);
        return this.clockLog[this.clockReads++]!;
      },
    });
    this.program = this.vm.load(text);
    this.statementLines = this.findStatementLines(this.program.main).sort((a, b) => a - b);
  }

  private write(text: string): void {
    if (this.outputLength === this.outputLog.length) this.outputLog += text;
    this.outputLength += text.length;
  }

  get machine(): VM {
    return this.vm;
  }

  get steps(): number {
    return this.vm.steps;
  }

  /** What the program has printed up to the current moment. */
  get output(): string {
    return this.outputLog.slice(0, this.outputLength);
  }

  get finished(): boolean {
    return this.vm.status === 'done' || this.vm.status === 'failed';
  }

  /** The prompt of the `input` that the program is waiting at, or null when it is not waiting. */
  get waitingFor(): string | null {
    return this.vm.status === 'waiting' ? this.question : null;
  }

  /** Types one line. Null means that there will be no more. */
  type(line: string | null): void {
    this.inputLog.push(line);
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

  /** Every step of the program goes through here, so that states get saved on the way. */
  private run(limit: number): void {
    if (this.finished) return;
    if (this.steps >= this.checkpoints.next) this.save();
    if (this.steps >= this.depthProfile.next) this.depthProfile.add(this.vm.depth);
    const next = Math.min(this.checkpoints.next, this.depthProfile.next);
    this.vm.run(Math.min(limit, next - this.steps));
  }

  private save(): void {
    const { outputLength, clockReads, linesRead } = this;
    try {
      const copy = copyState(this.vm.state, MAX_STATE_SIZE);
      this.checkpoints.add({ ...copy, outputLength, clockReads, linesRead });
    } catch (error) {
      if (!(error instanceof StateTooBig)) throw error;
      this.checkpoints.skip();
      this.memoryFull = true;
    }
  }

  /** Runs one time slice. Returns false when it is time to look: the end, a breakpoint, a question. */
  runSlice(maxInstructions: number): boolean {
    if (this.breakpoints.size === 0) this.run(maxInstructions);
    else {
      for (let i = 0; i < maxInstructions; i++) {
        this.run(1);
        if (!this.canRun || this.atBreakpoint) return false;
      }
    }
    return this.canRun;
  }

  private get canRun(): boolean {
    return this.vm.status === 'ready';
  }

  stepInstruction(): void {
    this.run(1);
  }

  /**
   * Prepares to move to the start of the next statement of the user's program. 'into' stops
   * anywhere, 'over' does not stop inside functions it calls, 'out' runs until the current function
   * has returned. Call the result until it returns true; each call runs up to `limit` instructions,
   * so that a step over a slow function does not freeze the page.
   */
  startStep(mode: StepMode): (limit: number) => boolean {
    const { depth } = this.vm;
    const deepest = mode === 'into' ? Infinity : mode === 'over' ? depth : depth - 1;
    return (limit) => {
      for (let i = 0; i < limit; i++) {
        this.run(1);
        if (!this.canRun || this.atBreakpoint) return true;
        if (this.vm.depth <= deepest && this.atStatement()) return true;
      }
      return false;
    };
  }

  step(mode: StepMode): void {
    const goOn = this.startStep(mode);
    while (!goOn(Infinity));
  }

  // Moving to any point in time

  /** Goes to the moment after `target` instructions, or as far as the program gets. */
  seek(target: number): void {
    const saved = this.checkpoints.before(target);
    if (saved && (target < this.steps || saved.state.steps > this.steps)) {
      this.vm.state = copyState(saved.state).state;
      this.memoryFull = false;
      this.outputLength = saved.outputLength;
      this.clockReads = saved.clockReads;
      this.linesRead = saved.linesRead;
    }
    while (this.steps < target && this.canRun) this.run(target - this.steps);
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
        this.run(1);
      }
      if (previous >= 0 || from === 0) return this.seek(Math.max(0, previous));
    }
  }

  get outputFull(): boolean {
    return this.outputLength > MAX_OUTPUT;
  }

  // Looking around

  private atStatement(): boolean {
    if (this.vm.depth === 0) return false;
    const { closure, ip } = this.vm.frame;
    return !closure.proto.isPrelude && closure.proto.statements.has(ip);
  }

  /** Whether the next statement has a breakpoint. */
  get atBreakpoint(): boolean {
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
