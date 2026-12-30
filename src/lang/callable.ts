import type { FunctionNode } from './ast.ts';
import type { FunctionProto } from './bytecode.ts';
import type { Value } from './values.ts';

/** What a built-in function may use besides its arguments. */
export interface NativeContext {
  write(text: string): void;
  /** Shows the prompt and returns what was typed, or nil when there is nothing more to read. */
  readLine(prompt: string): string | null;
  /** Seconds since some fixed moment. */
  clock(): number;
  /** A number from 0 up to, not including, 1. */
  random(): number;
  /** Reports work proportional to the size of the data, so that time slices stay short. */
  charge(amount: number): void;
}

/** A function implemented in TypeScript. */
export class NativeFunction {
  readonly name: string;
  readonly minArgs: number;
  readonly maxArgs: number;
  readonly call: (args: Value[], context: NativeContext) => Value;

  constructor(
    name: string,
    minArgs: number,
    maxArgs: number,
    call: (args: Value[], context: NativeContext) => Value,
  ) {
    this.name = name;
    this.minArgs = minArgs;
    this.maxArgs = maxArgs;
    this.call = call;
  }
}

/**
 * A variable captured by a closure. While its function is still running it points into the VM's
 * stack; when the variable goes out of scope, the value moves in here.
 */
export class Upvalue {
  slot: number;
  open = true;
  value: Value = null;

  constructor(slot: number) {
    this.slot = slot;
  }
}

/** A function at run time in the VM: its code plus the variables it captured. */
export class Closure {
  readonly proto: FunctionProto;
  readonly upvalues: Upvalue[];

  constructor(proto: FunctionProto, upvalues: Upvalue[]) {
    this.proto = proto;
    this.upvalues = upvalues;
  }

  get name(): string | null {
    return this.proto.name;
  }
}

/** One variable in the tree-walking interpreter. Each declaration adds a link to the chain. */
export interface Scope {
  readonly name: string;
  value: Value;
  readonly parent: Scope | null;
}

/** A function at run time in the tree-walking interpreter. */
export class TreeFunction {
  readonly node: FunctionNode;
  readonly scope: Scope | null;
  readonly isPrelude: boolean;

  constructor(node: FunctionNode, scope: Scope | null, isPrelude: boolean) {
    this.node = node;
    this.scope = scope;
    this.isPrelude = isPrelude;
  }

  get name(): string | null {
    return this.node.name;
  }
}

export type Callable = NativeFunction | Closure | TreeFunction;

/** Checks the number of arguments; both interpreters report it the same way. */
export function arityMessage(
  name: string | null,
  min: number,
  max: number,
  given: number,
): string | null {
  if (given >= min && given <= max) return null;
  const expected =
    min === max ? `${min}` : max === Infinity ? `at least ${min}` : `${min} to ${max}`;
  const noun = expected === '1' ? 'argument' : 'arguments';
  return `${name ?? 'this function'} takes ${expected} ${noun}, but got ${given}`;
}
