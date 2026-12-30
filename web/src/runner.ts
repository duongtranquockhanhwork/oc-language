import { Debugger, type StepMode } from '../../src/lang/debugger.ts';
import { CompileError, type Diagnostic } from '../../src/lang/source.ts';

/** Longest time the program may keep the page busy before the browser gets a turn. */
const SLICE_MS = 12;
const SLICE_INSTRUCTIONS = 20_000;
/** After this many instructions, a run stops and asks. */
const PATIENCE = 100_000_000;

export type Activity = 'idle' | 'running' | 'playing';

/** Runs or steps through the open program without blocking the page. */
export class Runner {
  /** Null while the program does not compile. */
  debug: Debugger | null = null;
  activity: Activity = 'idle';
  /** The furthest point reached so far, which is where the timeline ends. */
  reached = 0;
  /** False until the user runs or steps. Before that, no statement is the current one. */
  started = false;
  /** Why the program is standing still, in words. */
  note = '';
  /** Milliseconds between two steps of `play`. */
  playDelay = 400;

  private text = '';
  private breakpoints: number[] = [];
  /** Goes on with what was going on when the program asked for input. */
  private resume: (() => void) | null = null;
  private playTimer = 0;
  private readonly onChange: () => void;

  constructor(onChange: () => void) {
    this.onChange = onChange;
  }

  /** Forgets the program and its run. */
  close(): void {
    this.halt();
    this.debug = null;
    this.reached = 0;
    this.started = false;
    this.note = '';
    this.onChange();
  }

  /** Gets ready to run a program from the start. Returns what is wrong with it. */
  open(text: string): Diagnostic[] {
    this.close();
    this.text = text;
    try {
      this.debug = new Debugger(text);
      this.debug.setBreakpoints(this.breakpoints);
      return [];
    } catch (error) {
      if (!(error instanceof CompileError)) throw error;
      return error.diagnostics;
    }
  }

  setBreakpoints(lines: number[]): void {
    this.breakpoints = lines;
    this.debug?.setBreakpoints(lines);
  }

  run(): void {
    const debug = this.begin();
    if (!debug) return;
    if (!this.started && debug.atBreakpoint) {
      this.started = true;
      this.arrive(debug);
      return;
    }
    this.advance(debug, (limit) => !debug.runSlice(limit));
  }

  step(mode: StepMode): void {
    const debug = this.begin();
    if (!debug) return;
    // The first press shows where the program starts, instead of running a statement unseen.
    if (!this.started) this.move(() => {});
    else this.advance(debug, debug.startStep(mode));
  }

  play(): void {
    const debug = this.begin();
    if (!debug) return;
    this.started = true;
    this.activity = 'playing';
    let isThere = debug.startStep('into');
    const tick = () => {
      if (this.activity !== 'playing' || this.debug !== debug) return;
      const arrived = isThere(SLICE_INSTRUCTIONS);
      this.reached = Math.max(this.reached, debug.steps);
      const stops = debug.finished || debug.atBreakpoint || debug.waitingFor !== null;
      if (arrived && stops) {
        this.arrive(debug, () => this.play());
        return;
      }
      if (arrived) isThere = debug.startStep('into');
      this.playTimer = window.setTimeout(tick, arrived ? this.playDelay : 0);
      if (arrived) this.onChange();
    };
    this.onChange();
    this.playTimer = window.setTimeout(tick, this.playDelay);
  }

  /** Stops where the program happens to be. */
  stop(): void {
    this.halt();
    this.note = 'Stopped. You can look around and go on from here.';
    this.onChange();
  }

  /** Goes somewhere at once, for moves that are always short. */
  move(action: (debug: Debugger) => void): void {
    this.halt();
    const { debug } = this;
    if (!debug) return;
    this.started = true;
    action(debug);
    this.reached = Math.max(this.reached, debug.steps);
    this.arrive(debug);
  }

  /** Answers the question that the program is waiting at. Null: there is no more input. */
  type(line: string | null): void {
    const { debug, resume } = this;
    if (!debug || debug.waitingFor === null) return;
    debug.type(line);
    if (resume) resume();
    else this.run();
  }

  /** Stops what is going on. A program that has ended starts over, with new random numbers. */
  private begin(): Debugger | null {
    this.halt();
    if (this.debug?.finished) this.open(this.text);
    return this.debug;
  }

  private halt(): void {
    this.activity = 'idle';
    this.resume = null;
    clearTimeout(this.playTimer);
  }

  /** Calls `isThere` with a number of instructions to run, as often as it takes. */
  private advance(debug: Debugger, isThere: (limit: number) => boolean): void {
    this.started = true;
    this.activity = 'running';
    const patience = debug.steps + PATIENCE;
    const slice = () => {
      if (this.activity !== 'running' || this.debug !== debug) return;
      const deadline = performance.now() + SLICE_MS;
      let problem = '';
      let arrived = false;
      while (!arrived && !problem && performance.now() < deadline) {
        arrived = isThere(SLICE_INSTRUCTIONS);
        problem = this.tooMuch(debug, patience);
      }
      this.reached = Math.max(this.reached, debug.steps);
      if (arrived || problem) {
        this.arrive(debug, () => this.advance(debug, isThere), problem);
      } else {
        requestAnimationFrame(slice);
        this.onChange();
      }
    };
    slice();
  }

  private tooMuch(debug: Debugger, patience: number): string {
    if (debug.outputFull) return 'Paused: the program has printed more than this page can show.';
    if (debug.memoryFull) return 'Paused: the program holds more data than this page can handle.';
    if (debug.steps < patience) return '';
    return 'Paused after 100 million steps. If this is not an endless loop, press Continue.';
  }

  private arrive(debug: Debugger, resume: (() => void) | null = null, problem = ''): void {
    this.halt();
    this.note = problem || describe(debug);
    if (debug.waitingFor !== null) this.resume = resume;
    this.onChange();
  }
}

function describe(debug: Debugger): string {
  const steps = `${debug.steps.toLocaleString('en')} step${debug.steps === 1 ? '' : 's'}`;
  if (debug.machine.error) return `Stopped by an error after ${steps}.`;
  if (debug.finished) return `Finished after ${steps}.`;
  if (debug.waitingFor !== null) return 'Waiting for you to type a line.';
  const { line } = debug.source.position(debug.span!.start);
  return debug.atBreakpoint ? `At the breakpoint on line ${line}.` : `Next: line ${line}.`;
}
