import type { Span } from './source.ts';
import type { Value } from './values.ts';

/**
 * The instruction set of the virtual machine. An instruction is one 32-bit word, followed by one
 * word per operand. What each one does is in `INSTRUCTIONS`, in the same order.
 */
export const enum Op {
  Const,
  Nil,
  True,
  False,
  Pop,
  CloseUpvalue,
  Dup2,

  GetLocal,
  SetLocal,
  GetGlobal,
  SetGlobal,
  DefineGlobal,
  GetUpvalue,
  SetUpvalue,
  GetBuiltin,

  Add,
  Subtract,
  Multiply,
  Divide,
  Modulo,
  Negate,
  Not,
  Equal,
  NotEqual,
  Less,
  LessEqual,
  Greater,
  GreaterEqual,

  Jump,
  JumpIfFalse,
  AndJump,
  OrJump,
  CheckBool,

  Array,
  Map,
  GetIndex,
  SetIndex,
  Interpolate,

  Closure,
  Call,
  Return,

  Loop,
  LoopRange,
  Next,

  Try,
  EndTry,
}

export type OperandKind =
  'constant' | 'slot' | 'global' | 'upvalue' | 'builtin' | 'target' | 'count' | 'fn';

export interface InstructionInfo {
  name: string;
  operands: readonly OperandKind[];
  /** What it takes from the top of the stack, and what it leaves there: "a b -> c". */
  effect: string;
  about: string;
}

const info = (
  name: string,
  operands: readonly OperandKind[],
  effect: string,
  about: string,
): InstructionInfo => ({ name, operands, effect, about });

export const INSTRUCTIONS: readonly InstructionInfo[] = [
  info('CONST', ['constant'], '-> value', 'Puts a constant of this function on the stack.'),
  info('NIL', [], '-> nil', 'Puts nil on the stack.'),
  info('TRUE', [], '-> true', 'Puts true on the stack.'),
  info('FALSE', [], '-> false', 'Puts false on the stack.'),
  info('POP', [], 'a ->', 'Throws the top value away.'),
  info('CLOSE_UPVALUE', [], 'a ->', 'Moves a variable into the closures that captured it.'),
  info('DUP2', [], 'a b -> a b a b', 'Repeats the top two values, for list[i] += 1.'),

  info('GET_LOCAL', ['slot'], '-> value', 'Reads a variable of the current call.'),
  info('SET_LOCAL', ['slot'], 'value ->', 'Changes a variable of the current call.'),
  info('GET_GLOBAL', ['global'], '-> value', 'Reads a global variable.'),
  info('SET_GLOBAL', ['global'], 'value ->', 'Changes a global variable.'),
  info('DEFINE_GLOBAL', ['global'], 'value ->', 'Gives a global variable its first value.'),
  info('GET_UPVALUE', ['upvalue'], '-> value', 'Reads a captured variable.'),
  info('SET_UPVALUE', ['upvalue'], 'value ->', 'Changes a captured variable.'),
  info('GET_BUILTIN', ['builtin'], '-> function', 'Puts a built-in function on the stack.'),

  info('ADD', [], 'a b -> a + b', 'Adds numbers, or joins two strings or two arrays.'),
  info('SUBTRACT', [], 'a b -> a - b', 'Subtracts.'),
  info('MULTIPLY', [], 'a b -> a * b', 'Multiplies.'),
  info('DIVIDE', [], 'a b -> a / b', 'Divides.'),
  info('MODULO', [], 'a b -> a % b', 'Gives the rest of a division, with the sign of b.'),
  info('NEGATE', [], 'a -> -a', 'Changes the sign.'),
  info('NOT', [], 'a -> not a', 'Turns true into false and false into true.'),
  info('EQUAL', [], 'a b -> a == b', 'Asks whether two values are the same.'),
  info('NOT_EQUAL', [], 'a b -> a != b', 'Asks whether two values differ.'),
  info('LESS', [], 'a b -> a < b', 'Compares two numbers or two strings.'),
  info('LESS_EQUAL', [], 'a b -> a <= b', 'Compares two numbers or two strings.'),
  info('GREATER', [], 'a b -> a > b', 'Compares two numbers or two strings.'),
  info('GREATER_EQUAL', [], 'a b -> a >= b', 'Compares two numbers or two strings.'),

  info('JUMP', ['target'], '->', 'Goes on somewhere else.'),
  info('JUMP_IF_FALSE', ['target'], 'a ->', 'Goes on somewhere else if a is false.'),
  info('AND_JUMP', ['target'], 'a -> a, or nothing', 'If a is false, keeps it and skips the rest.'),
  info('OR_JUMP', ['target'], 'a -> a, or nothing', 'If a is true, keeps it and skips the rest.'),
  info('CHECK_BOOL', [], 'a -> a', 'Fails unless a is true or false.'),

  info('ARRAY', ['count'], 'a b c -> [a, b, c]', 'Makes an array.'),
  info('MAP', ['count'], 'k1 v1 k2 v2 -> {k1: v1, k2: v2}', 'Makes a map.'),
  info('GET_INDEX', [], 'target index -> target[index]', 'Reads one item.'),
  info('SET_INDEX', [], 'target index value ->', 'Changes one item.'),
  info('INTERPOLATE', ['count'], 'a b c -> text', 'Joins the pieces of a string.'),

  info('CLOSURE', ['fn'], '-> function', 'Makes a function, and captures the variables it uses.'),
  info('CALL', ['count'], 'f a b -> result', 'Calls a function with its arguments.'),
  info('RETURN', [], 'a ->', 'Ends the current call. The caller finds a on its stack.'),

  info('LOOP', [], 'value -> position', 'Starts a loop over a value.'),
  info('LOOP_RANGE', [], 'from to -> position', 'Starts a loop over a range.'),
  info(
    'NEXT',
    ['target', 'count'],
    'position -> position item',
    'Puts the next item on the stack, or leaves the loop.',
  ),

  info('TRY', ['target'], '->', 'From here on, an error goes on at the catch block.'),
  info('END_TRY', [], '->', 'The try block ended without an error.'),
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
