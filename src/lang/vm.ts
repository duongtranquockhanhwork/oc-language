import { BUILTINS } from './builtins.ts';
import { type CompiledProgram, type FunctionProto, Op } from './bytecode.ts';
import { arityMessage, Closure, type NativeContext, NativeFunction, Upvalue } from './callable.ts';
import { compile, compilePrelude, GlobalTable } from './compiler.ts';
import {
  binary,
  getIndex,
  interpolate,
  LoopCursor,
  mapKey,
  negate,
  setIndex,
  truth,
} from './operators.ts';
import { Random } from './random.ts';
import { type Diagnostic, runtimeError, Source } from './source.ts';
import { describeValue, errorValue, Fault, type OcMap, type Value } from './values.ts';

/** Loop cursors live on the stack too, but no program can get hold of one. */
export type StackValue = Value | LoopCursor;

export interface VmOptions {
  write?: (text: string) => void;
  /** The next line of input. Null: there will be no more. Undefined: not typed yet, so wait. */
  readLine?: (prompt: string) => string | null | undefined;
  clock?: () => number;
  /** Two runs with the same seed get the same random numbers. */
  seed?: number;
  maxCallDepth?: number;
}

/** `waiting`: the program asked for input that is not there yet. `run` tries again. */
export type VmStatus = 'ready' | 'waiting' | 'done' | 'failed';

/** One active function call. */
export interface Frame {
  closure: Closure;
  /** Offset of the next instruction. */
  ip: number;
  /** Stack position of the first argument. The function itself sits just below. */
  base: number;
}

/** Where to go on after an error inside a `try` block. */
export interface Handler {
  /** Number of active calls when the block started. */
  depth: number;
  /** Offset of the `catch` block. */
  target: number;
  /** Height of the stack when the block started. */
  top: number;
}

/** Everything that changes while a program runs. */
export interface MachineState {
  steps: number;
  random: number;
  globals: (Value | undefined)[];
  stack: StackValue[];
  frames: Frame[];
  openUpvalues: Upvalue[];
  handlers: Handler[];
}

/** An array's cost in work units is its size divided by this. */
const WORK_PER_INSTRUCTION = 16;

/** Leaves the instruction that asked for input unfinished, to be run again later. */
class InputNeeded extends Error {}

export class VM {
  readonly globals: (Value | undefined)[] = [];
  readonly globalTable = new GlobalTable();
  readonly stack: StackValue[] = [];
  /** Frames above `depth` are left over from earlier calls and get reused. */
  readonly frames: Frame[] = [];
  depth = 0;
  /** Number of values on the stack. */
  top = 0;
  /** Instructions executed so far. */
  steps = 0;
  status: VmStatus = 'done';
  error: Diagnostic | null = null;
  result: Value = null;

  /** Captured variables that still live on the stack, ordered by slot. */
  readonly openUpvalues: Upvalue[] = [];
  /** Open `try` blocks, innermost last. */
  readonly handlers: Handler[] = [];
  readonly random: Random;

  private readonly maxCallDepth: number;
  private readonly context: NativeContext;
  private source = new Source('');
  private work = 0;

  constructor(options: VmOptions = {}) {
    this.maxCallDepth = options.maxCallDepth ?? 10_000;
    this.random = new Random(options.seed ?? Math.floor(Math.random() * 2 ** 32));
    this.context = {
      write: options.write ?? (() => {}),
      readLine: (prompt) => {
        const line = options.readLine ? options.readLine(prompt) : null;
        if (line === undefined) throw new InputNeeded();
        return line;
      },
      clock: options.clock ?? (() => performance.now() / 1000),
      random: () => this.random.next(),
      charge: (amount) => {
        this.work += amount;
      },
    };
    this.start(compilePrelude(this.globalTable));
    this.run();
    this.steps = 0;
  }

  /** Compiles a program against the current globals and gets ready to run it. */
  load(text: string): CompiledProgram {
    const program = compile(text, { globals: this.globalTable });
    this.source = new Source(text);
    this.start(program);
    return program;
  }

  private start(program: CompiledProgram): void {
    const main = new Closure(program.main, []);
    // A program that failed or was stopped may have left functions behind that are still in use.
    this.closeUpvalues(0);
    this.handlers.length = 0;
    this.stack.length = 0;
    this.stack.push(main);
    this.top = 1;
    this.depth = 0;
    this.pushFrame(main, 1);
    this.status = 'ready';
    this.error = null;
    this.result = null;
  }

  get frame(): Frame {
    return this.frames[this.depth - 1]!;
  }

  /** The state in between two instructions. Its objects are still the ones the program uses. */
  get state(): MachineState {
    const { steps, globals, openUpvalues, handlers } = this;
    return {
      steps,
      random: this.random.state,
      globals,
      stack: this.stack.slice(0, this.top),
      frames: this.frames.slice(0, this.depth),
      openUpvalues,
      handlers,
    };
  }

  /** Goes on from a state that this machine was in earlier. */
  set state(state: MachineState) {
    this.steps = state.steps;
    this.random.state = state.random;
    replace(this.globals, state.globals);
    replace(this.stack, state.stack);
    replace(this.frames, state.frames);
    replace(this.openUpvalues, state.openUpvalues);
    replace(this.handlers, state.handlers);
    this.top = state.stack.length;
    this.depth = state.frames.length;
    this.status = 'ready';
    this.error = null;
    this.result = null;
  }

  /**
   * Executes up to `limit` instructions and returns, so that the caller can stop, look around, or
   * let the browser draw. It may return early after instructions that touched a lot of data.
   */
  run(limit = Infinity): VmStatus {
    if (this.status === 'waiting') this.status = 'ready';
    if (this.status !== 'ready') return this.status;

    // Copies of the machine's registers. Local variables are much faster than fields here.
    const { stack, globals } = this;
    let frame = this.frame;
    let { code, constants } = frame.closure.proto;
    let { ip, base } = frame;
    let { top } = this;
    let executed = 0;
    let budget = limit;
    /** Offset of the instruction being executed. */
    let at = ip;

    for (;;) {
      try {
        while (executed < budget) {
          executed++;
          at = ip;
          switch (code[ip++] as Op) {
            case Op.Const:
              stack[top++] = constants[code[ip++]!]!;
              break;
            case Op.Nil:
              stack[top++] = null;
              break;
            case Op.True:
              stack[top++] = true;
              break;
            case Op.False:
              stack[top++] = false;
              break;
            case Op.Pop:
              top--;
              break;
            case Op.CloseUpvalue:
              this.closeUpvalues(--top);
              break;
            case Op.Dup2:
              stack[top] = stack[top - 2]!;
              stack[top + 1] = stack[top - 1]!;
              top += 2;
              break;

            case Op.GetLocal:
              stack[top++] = stack[base + code[ip++]!]!;
              break;
            case Op.SetLocal:
              stack[base + code[ip++]!] = stack[--top]!;
              break;
            case Op.GetGlobal: {
              const value = globals[code[ip++]!];
              if (value === undefined) throw this.unsetGlobal(code[ip - 1]!);
              stack[top++] = value;
              break;
            }
            case Op.SetGlobal: {
              const slot = code[ip++]!;
              if (globals[slot] === undefined) throw this.unsetGlobal(slot);
              globals[slot] = stack[--top] as Value;
              break;
            }
            case Op.DefineGlobal:
              globals[code[ip++]!] = stack[--top] as Value;
              break;
            case Op.GetUpvalue: {
              const upvalue = frame.closure.upvalues[code[ip++]!]!;
              stack[top++] = upvalue.open ? stack[upvalue.slot]! : upvalue.value;
              break;
            }
            case Op.SetUpvalue: {
              const upvalue = frame.closure.upvalues[code[ip++]!]!;
              const value = stack[--top] as Value;
              if (upvalue.open) stack[upvalue.slot] = value;
              else upvalue.value = value;
              break;
            }
            case Op.GetBuiltin:
              stack[top++] = BUILTINS[code[ip++]!]!;
              break;

            // Two numbers take the short path. Everything else, errors included, goes to `binary`.
            case Op.Add: {
              const b = stack[--top] as Value;
              const a = stack[top - 1] as Value;
              if (typeof a === 'number' && typeof b === 'number') stack[top - 1] = a + b;
              else {
                const sum = binary('+', a, b);
                stack[top - 1] = sum;
                if (Array.isArray(sum)) budget -= sum.length / WORK_PER_INSTRUCTION;
              }
              break;
            }
            case Op.Subtract: {
              const b = stack[--top] as Value;
              const a = stack[top - 1] as Value;
              if (typeof a === 'number' && typeof b === 'number') stack[top - 1] = a - b;
              else stack[top - 1] = binary('-', a, b);
              break;
            }
            case Op.Multiply: {
              const b = stack[--top] as Value;
              const a = stack[top - 1] as Value;
              if (typeof a === 'number' && typeof b === 'number') stack[top - 1] = a * b;
              else stack[top - 1] = binary('*', a, b);
              break;
            }
            case Op.Divide: {
              const b = stack[--top] as Value;
              stack[top - 1] = binary('/', stack[top - 1] as Value, b);
              break;
            }
            case Op.Modulo: {
              const b = stack[--top] as Value;
              const a = stack[top - 1] as Value;
              if (typeof a === 'number' && typeof b === 'number' && a >= 0 && b > 0) {
                stack[top - 1] = a % b;
              } else stack[top - 1] = binary('%', a, b);
              break;
            }
            case Op.Negate:
              stack[top - 1] = negate(stack[top - 1] as Value);
              break;
            case Op.Not:
              stack[top - 1] = !truth(stack[top - 1] as Value);
              break;
            case Op.Equal:
              top--;
              stack[top - 1] = stack[top - 1] === stack[top];
              break;
            case Op.NotEqual:
              top--;
              stack[top - 1] = stack[top - 1] !== stack[top];
              break;
            case Op.Less: {
              const b = stack[--top] as Value;
              const a = stack[top - 1] as Value;
              if (typeof a === 'number' && typeof b === 'number') stack[top - 1] = a < b;
              else stack[top - 1] = binary('<', a, b);
              break;
            }
            case Op.LessEqual: {
              const b = stack[--top] as Value;
              const a = stack[top - 1] as Value;
              if (typeof a === 'number' && typeof b === 'number') stack[top - 1] = a <= b;
              else stack[top - 1] = binary('<=', a, b);
              break;
            }
            case Op.Greater: {
              const b = stack[--top] as Value;
              const a = stack[top - 1] as Value;
              if (typeof a === 'number' && typeof b === 'number') stack[top - 1] = a > b;
              else stack[top - 1] = binary('>', a, b);
              break;
            }
            case Op.GreaterEqual: {
              const b = stack[--top] as Value;
              const a = stack[top - 1] as Value;
              if (typeof a === 'number' && typeof b === 'number') stack[top - 1] = a >= b;
              else stack[top - 1] = binary('>=', a, b);
              break;
            }

            case Op.Jump:
              ip = code[ip]!;
              break;
            case Op.JumpIfFalse: {
              const value = stack[--top];
              if (value === false) ip = code[ip]!;
              else if (value === true) ip++;
              else truth(value as Value);
              break;
            }
            case Op.AndJump:
              if (truth(stack[top - 1] as Value)) {
                top--;
                ip++;
              } else ip = code[ip]!;
              break;
            case Op.OrJump:
              if (truth(stack[top - 1] as Value)) ip = code[ip]!;
              else {
                top--;
                ip++;
              }
              break;
            case Op.CheckBool:
              truth(stack[top - 1] as Value);
              break;

            case Op.Array: {
              const count = code[ip++]!;
              top -= count;
              stack[top] = stack.slice(top, top + count) as Value[];
              top++;
              break;
            }
            case Op.Map: {
              const count = code[ip++]!;
              const map: OcMap = new Map();
              top -= count * 2;
              for (let i = 0; i < count; i++) {
                map.set(mapKey(stack[top + i * 2] as Value), stack[top + i * 2 + 1] as Value);
              }
              stack[top++] = map;
              break;
            }
            case Op.GetIndex: {
              const index = stack[--top] as Value;
              stack[top - 1] = getIndex(stack[top - 1] as Value, index);
              break;
            }
            case Op.SetIndex:
              top -= 3;
              setIndex(stack[top] as Value, stack[top + 1] as Value, stack[top + 2] as Value);
              break;
            case Op.Interpolate: {
              const count = code[ip++]!;
              top -= count;
              stack[top] = interpolate(stack.slice(top, top + count) as Value[]);
              top++;
              break;
            }

            case Op.Closure: {
              const proto = frame.closure.proto.protos[code[ip++]!]!;
              // A function that captures itself needs its slot filled before it is captured.
              stack[top] = null;
              stack[top] = new Closure(proto, this.captureAll(proto, frame));
              top++;
              break;
            }
            case Op.Call: {
              const argCount = code[ip++]!;
              const callee = stack[top - argCount - 1] as Value;
              if (callee instanceof Closure) {
                const { proto } = callee;
                if (argCount !== proto.arity) throw wrongArity(callee, argCount);
                frame.ip = ip;
                base = top - argCount;
                this.pushFrame(callee, base);
                frame = this.frame;
                ({ code, constants } = proto);
                ip = 0;
              } else if (callee instanceof NativeFunction) {
                if (argCount < callee.minArgs || argCount > callee.maxArgs) {
                  throw wrongArity(callee, argCount);
                }
                const args = stack.slice(top - argCount, top) as Value[];
                const result = callee.call(args, this.context);
                top -= argCount;
                stack[top - 1] = result;
                if (this.work > 0) {
                  budget -= this.work / WORK_PER_INSTRUCTION;
                  this.work = 0;
                }
              } else throw new Fault(`cannot call ${describeValue(callee)}`);
              break;
            }
            case Op.Return: {
              const result = stack[top - 1] as Value;
              if (this.openUpvalues.length > 0) this.closeUpvalues(base);
              top = base - 1;
              this.depth--;
              if (this.depth === 0) {
                this.status = 'done';
                this.result = result;
                // Let go of everything the program left behind.
                stack.length = 0;
                top = 0;
                budget = 0;
                break;
              }
              stack[top++] = result;
              frame = this.frame;
              ({ code, constants } = frame.closure.proto);
              ({ ip, base } = frame);
              break;
            }

            case Op.Loop:
              stack[top - 1] = new LoopCursor(stack[top - 1] as Value);
              break;
            case Op.LoopRange: {
              const to = stack[--top] as Value;
              stack[top - 1] = new LoopCursor(null, { from: stack[top - 1] as Value, to });
              break;
            }
            case Op.Next: {
              const cursor = stack[top - 1] as LoopCursor;
              if (!cursor.advance()) ip = code[ip]!;
              else {
                if (code[ip + 1] === 2) {
                  stack[top++] = cursor.key;
                  stack[top++] = cursor.item;
                } else stack[top++] = cursor.single;
                ip += 2;
              }
              break;
            }

            case Op.Try:
              this.handlers.push({ depth: this.depth, target: code[ip++]!, top });
              break;
            case Op.EndTry:
              this.handlers.pop();
              break;
          }
        }
        frame.ip = ip;
        break;
      } catch (error) {
        frame.ip = at;
        if (error instanceof InputNeeded) {
          executed--;
          this.status = 'waiting';
          break;
        }
        if (!(error instanceof Fault)) throw error;
        if (this.handlers.length === 0) {
          this.status = 'failed';
          this.error = this.describeFault(error, 0);
          break;
        }
        top = this.catchFault(error);
        frame = this.frame;
        ({ code, constants } = frame.closure.proto);
        ({ ip, base } = frame);
      }
    }
    this.top = top;
    this.steps += executed;
    this.work = 0;
    return this.status;
  }

  /**
   * Leaves every call and block inside the innermost `try` and gets ready to go on at its `catch`,
   * with the error on the stack. Returns the new height of the stack.
   */
  private catchFault(fault: Fault): number {
    const handler = this.handlers.pop()!;
    let userCall = this.depth - 1;
    while (this.frames[userCall]!.closure.proto.isPrelude) userCall--;
    const { message, span } = this.describeFault(fault, userCall);
    const { line } = this.source.position(span.start);
    this.closeUpvalues(handler.top);
    this.depth = handler.depth;
    this.frame.ip = handler.target;
    this.stack[handler.top] = errorValue(message, line, fault.value);
    return handler.top + 1;
  }

  private pushFrame(closure: Closure, base: number): void {
    if (this.depth >= this.maxCallDepth) {
      throw new Fault(
        `more than ${this.maxCallDepth} calls inside each other`,
        'a function that calls itself needs a case where it stops',
      );
    }
    const reused = this.frames[this.depth];
    if (reused) {
      reused.closure = closure;
      reused.ip = 0;
      reused.base = base;
    } else this.frames.push({ closure, ip: 0, base });
    this.depth++;
  }

  private captureAll(proto: FunctionProto, frame: Frame): Upvalue[] {
    return proto.captures.map(({ fromLocal, index }) =>
      fromLocal ? this.captureSlot(frame.base + index) : frame.closure.upvalues[index]!,
    );
  }

  /** Closures that capture the same variable must share one Upvalue to see each other's changes. */
  private captureSlot(slot: number): Upvalue {
    const open = this.openUpvalues;
    let i = open.length;
    while (i > 0 && open[i - 1]!.slot > slot) i--;
    if (i > 0 && open[i - 1]!.slot === slot) return open[i - 1]!;
    const upvalue = new Upvalue(slot);
    open.splice(i, 0, upvalue);
    return upvalue;
  }

  /** Moves captured variables at or above `from` off the stack. */
  private closeUpvalues(from: number): void {
    const open = this.openUpvalues;
    while (open.length > 0 && open[open.length - 1]!.slot >= from) {
      const upvalue = open.pop()!;
      upvalue.value = this.stack[upvalue.slot] as Value;
      upvalue.open = false;
    }
  }

  private unsetGlobal(slot: number): Fault {
    const name = this.globalTable.names[slot];
    return new Fault(`'${name}' is used before it has a value`, `move 'let ${name}' further up`);
  }

  /** Describes an error with the calls that led to it, starting from call number `first`. */
  private describeFault(fault: Fault, first: number): Diagnostic {
    const calls = this.frames.slice(first, this.depth).map((frame) => {
      const { name, isPrelude, spans } = frame.closure.proto;
      // A frame that is waiting for a call to return already points past the call.
      const ip = frame === this.frame ? frame.ip : frame.ip - 1;
      return { name, isPrelude, span: spans[ip]! };
    });
    return runtimeError(fault, calls);
  }
}

/** The run loop holds on to these arrays, so their contents are replaced rather than the arrays. */
function replace<T>(target: T[], items: T[]): void {
  target.length = items.length;
  for (let i = 0; i < items.length; i++) target[i] = items[i]!;
}

function wrongArity(callee: Closure | NativeFunction, given: number): Fault {
  const [min, max] =
    callee instanceof Closure
      ? [callee.proto.arity, callee.proto.arity]
      : [callee.minArgs, callee.maxArgs];
  return new Fault(arityMessage(callee.name, min, max, given)!);
}
