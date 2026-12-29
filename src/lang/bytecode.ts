import type { Span } from './source.ts';
import type { Value } from './values.ts';

/**
 * The instruction set of the virtual machine. An instruction is one 32-bit word, followed by one
 * word per operand. "a b -> c" shows what it takes from the top of the stack and what it leaves.
 */
export const enum Op {
  Const, //        -> constants[k]
  Nil, //          -> nil
  True, //         -> true
  False, //        -> false
  Pop, //          a ->
  CloseUpvalue, // a ->            and moves a into the closures that captured it
  Dup2, //         a b -> a b a b

  GetLocal, //     -> value        slot counts from the function's first argument
  SetLocal, //     value ->
  GetGlobal, //    -> value
  SetGlobal, //    value ->
  DefineGlobal, // value ->        unlike SetGlobal, allowed before the variable has a value
  GetUpvalue, //   -> value
  SetUpvalue, //   value ->
  GetBuiltin, //   -> function

  Add, //          a b -> a + b
  Subtract,
  Multiply,
  Divide,
  Modulo,
  Negate, //       a -> -a
  Not, //          a -> not a
  Equal, //        a b -> a == b
  NotEqual,
  Less,
  LessEqual,
  Greater,
  GreaterEqual,

  Jump,
  JumpIfFalse, //  a ->
  AndJump, //      false -> false  and jumps; true -> (nothing) and goes on
  OrJump, //       true -> true    and jumps; false -> (nothing) and goes on
  CheckBool, //    a -> a          or an error if a is not a bool

  Array, //        a b c -> [a, b, c]
  Map, //          k1 v1 k2 v2 -> {k1: v1, k2: v2}
  GetIndex, //     target index -> target[index]
  SetIndex, //     target index value ->
  Interpolate, //  a b c -> text

  Closure, //      -> function
  Call, //         f a b -> result
  Return, //       a ->            and continues in the caller with a on its stack

  Loop, //         value -> cursor
  LoopRange, //    from to -> cursor
  Next, //         cursor -> cursor item, or cursor key item; jumps when there is nothing left
}

export type OperandKind =
  'constant' | 'slot' | 'global' | 'upvalue' | 'builtin' | 'target' | 'count' | 'fn';

/** Mnemonic and operands of every instruction, in the order of `Op`. */
export const INSTRUCTIONS: readonly { name: string; operands: readonly OperandKind[] }[] = [
  { name: 'CONST', operands: ['constant'] },
  { name: 'NIL', operands: [] },
  { name: 'TRUE', operands: [] },
  { name: 'FALSE', operands: [] },
  { name: 'POP', operands: [] },
  { name: 'CLOSE_UPVALUE', operands: [] },
  { name: 'DUP2', operands: [] },
  { name: 'GET_LOCAL', operands: ['slot'] },
  { name: 'SET_LOCAL', operands: ['slot'] },
  { name: 'GET_GLOBAL', operands: ['global'] },
  { name: 'SET_GLOBAL', operands: ['global'] },
  { name: 'DEFINE_GLOBAL', operands: ['global'] },
  { name: 'GET_UPVALUE', operands: ['upvalue'] },
  { name: 'SET_UPVALUE', operands: ['upvalue'] },
  { name: 'GET_BUILTIN', operands: ['builtin'] },
  { name: 'ADD', operands: [] },
  { name: 'SUBTRACT', operands: [] },
  { name: 'MULTIPLY', operands: [] },
  { name: 'DIVIDE', operands: [] },
  { name: 'MODULO', operands: [] },
  { name: 'NEGATE', operands: [] },
  { name: 'NOT', operands: [] },
  { name: 'EQUAL', operands: [] },
  { name: 'NOT_EQUAL', operands: [] },
  { name: 'LESS', operands: [] },
  { name: 'LESS_EQUAL', operands: [] },
  { name: 'GREATER', operands: [] },
  { name: 'GREATER_EQUAL', operands: [] },
  { name: 'JUMP', operands: ['target'] },
  { name: 'JUMP_IF_FALSE', operands: ['target'] },
  { name: 'AND_JUMP', operands: ['target'] },
  { name: 'OR_JUMP', operands: ['target'] },
  { name: 'CHECK_BOOL', operands: [] },
  { name: 'ARRAY', operands: ['count'] },
  { name: 'MAP', operands: ['count'] },
  { name: 'GET_INDEX', operands: [] },
  { name: 'SET_INDEX', operands: [] },
  { name: 'INTERPOLATE', operands: ['count'] },
  { name: 'CLOSURE', operands: ['fn'] },
  { name: 'CALL', operands: ['count'] },
  { name: 'RETURN', operands: [] },
  { name: 'LOOP', operands: [] },
  { name: 'LOOP_RANGE', operands: [] },
  { name: 'NEXT', operands: ['target', 'count'] },
];

/** Where a local variable lives, and for which instructions. Only the debugger reads this. */
export interface LocalInfo {
  name: string;
  slot: number;
  from: number;
  to: number;
}

/** Tells `Closure` where to find each captured variable. */
export interface CaptureInfo {
  name: string;
  /** True: a local of the enclosing function. False: something that function captured itself. */
  fromLocal: boolean;
  index: number;
}

/** A compiled function, shared by all closures made from it. */
export interface FunctionProto {
  name: string | null;
  arity: number;
  code: Int32Array;
  constants: Value[];
  protos: FunctionProto[];
  captures: CaptureInfo[];
  /** Source position of the instruction at each code offset. */
  spans: Span[];
  /** Code offsets at which a statement starts. */
  statements: Set<number>;
  locals: LocalInfo[];
  isPrelude: boolean;
}

export interface CompiledProgram {
  main: FunctionProto;
  globalNames: readonly string[];
}

export function instructionLength(op: number): number {
  return 1 + INSTRUCTIONS[op]!.operands.length;
}
