import { Closure, Upvalue } from './callable.ts';
import { LoopCursor } from './operators.ts';
import type { MachineState } from './vm.ts';

/** Thrown by `copyState` when a state holds more values than are worth copying. */
export class StateTooBig extends Error {}

/**
 * Copies a state so that the program can run on without changing the copy. Connections survive: two
 * variables that held the same array hold the same copy, and closures still share their variables.
 */
export function copyState(state: MachineState, maxSize = Infinity): Checkpoint {
  const copier = new Copier();
  const copy = <T>(value: T) => copier.copy(value);
  const copied: MachineState = {
    steps: state.steps,
    random: state.random,
    globals: state.globals.map(copy),
    stack: state.stack.map(copy),
    frames: state.frames.map((frame) => ({ ...frame, closure: copy(frame.closure) })),
    openUpvalues: state.openUpvalues.map(copy),
    handlers: state.handlers.map((handler) => ({ ...handler })),
  };
  return { state: copied, size: copier.finish(maxSize) + state.stack.length + state.frames.length };
}

class Copier {
  private readonly copies = new Map<object, object>();
  /** Copies whose contents still point at the originals. */
  private readonly shallow: object[] = [];

  /** Returns the copy that belongs to `value`. Its contents follow in `finish`. */
  copy<T>(value: T): T {
    if (typeof value !== 'object' || value === null) return value;
    let copy = this.copies.get(value);
    if (!copy) {
      copy = shallowCopy(value);
      this.copies.set(value, copy);
      if (copy !== value) this.shallow.push(copy);
    }
    return copy as T;
  }

  /** Returns the number of values copied. A loop, because a list can be nested very deeply. */
  finish(maxSize: number): number {
    let size = 0;
    const copy = <T>(value: T) => this.copy(value);
    for (let item = this.shallow.pop(); item; item = this.shallow.pop()) {
      if (Array.isArray(item)) {
        size += item.length;
        for (let i = 0; i < item.length; i++) {
          if (typeof item[i] === 'object') item[i] = copy(item[i]);
        }
      } else if (item instanceof Map) {
        size += item.size * 4;
        for (const [key, value] of item) {
          if (typeof value === 'object') item.set(key, copy(value));
        }
      } else if (item instanceof Closure) {
        for (let i = 0; i < item.upvalues.length; i++) item.upvalues[i] = copy(item.upvalues[i]!);
      } else if (item instanceof Upvalue) item.value = copy(item.value);
      else if (item instanceof LoopCursor) item.relink(copy);
      size += 4;
      if (size > maxSize) throw new StateTooBig();
    }
    return size;
  }
}

function shallowCopy(value: object): object {
  if (Array.isArray(value)) return value.slice();
  if (value instanceof Map) return new Map(value);
  if (value instanceof LoopCursor) return value.clone();
  if (value instanceof Upvalue) return Object.assign(new Upvalue(value.slot), value);
  if (value instanceof Closure && value.upvalues.length > 0) {
    return new Closure(value.proto, value.upvalues.slice());
  }
  // Built-in functions, and those that captured nothing, never change.
  return value;
}

export interface Checkpoint {
  state: MachineState;
  /** Roughly how many values it holds. */
  size: number;
}

const FIRST_INTERVAL = 50_000;
const MAX_COUNT = 64;
/** In values, over all checkpoints together. That is about 100 MB. */
const MAX_SIZE = 8_000_000;
/** Copying more than this would freeze the page for a noticeable time. */
export const MAX_STATE_SIZE = 5_000_000;

/**
 * The moments of a run that going back can start from. They are evenly spaced: when there are too
 * many, every second one goes and the distance doubles. So however long a program runs, a step back
 * costs at most about a 30th of the run, and the memory stays limited.
 */
export class Checkpoints<T extends Checkpoint> {
  private list: T[] = [];
  private interval: number;

  constructor(interval = FIRST_INTERVAL) {
    this.interval = interval;
  }

  /** The next step at which a new one is worth saving. */
  get next(): number {
    const last = this.list.at(-1);
    return last ? last.state.steps + this.interval : 0;
  }

  /** Goes without the one that is due, because it cannot be saved. */
  skip(): void {
    this.interval *= 2;
  }

  add(checkpoint: T): void {
    this.list.push(checkpoint);
    while (this.list.length > 1 && this.isTooMuch()) {
      // The first one always stays: it is the start of the program.
      this.list = this.list.filter((_, i) => i % 2 === 0);
      this.interval *= 2;
    }
  }

  /** The last one at or before a step. */
  before(step: number): T {
    return this.list.findLast(({ state }) => state.steps <= step)!;
  }

  private isTooMuch(): boolean {
    const size = this.list.reduce((total, checkpoint) => total + checkpoint.size, 0);
    return this.list.length > MAX_COUNT || size > MAX_SIZE;
  }
}
