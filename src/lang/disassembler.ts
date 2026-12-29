import { BUILTINS } from './builtins.ts';
import {
  type FunctionProto,
  INSTRUCTIONS,
  instructionLength,
  type OperandKind,
} from './bytecode.ts';
import type { Source } from './source.ts';
import { inspectValue } from './values.ts';

export interface Instruction {
  offset: number;
  name: string;
  operands: number[];
  /** What the operands refer to: a variable name, a constant, a jump target. */
  note: string;
}

export function disassemble(proto: FunctionProto, globalNames: readonly string[]): Instruction[] {
  const list: Instruction[] = [];
  for (let offset = 0; offset < proto.code.length; ) {
    const info = INSTRUCTIONS[proto.code[offset]!]!;
    const operands = info.operands.map((_, i) => proto.code[offset + 1 + i]!);
    const notes = info.operands.map((kind, i) =>
      explain(proto, globalNames, offset, kind, operands[i]!),
    );
    list.push({ offset, name: info.name, operands, note: notes.filter(Boolean).join(' ') });
    offset += instructionLength(proto.code[offset]!);
  }
  return list;
}

function explain(
  proto: FunctionProto,
  globalNames: readonly string[],
  offset: number,
  kind: OperandKind,
  operand: number,
): string {
  switch (kind) {
    case 'constant':
      return shorten(inspectValue(proto.constants[operand]!));
    case 'slot':
      return localName(proto, operand, offset);
    case 'global':
      return globalNames[operand]!;
    case 'upvalue':
      return proto.captures[operand]!.name;
    case 'builtin':
      return BUILTINS[operand]!.name;
    case 'fn':
      return proto.protos[operand]!.name ?? 'fn';
    case 'target':
      return `-> ${operand}`;
    case 'count':
      return '';
  }
}

/** The variable in `slot` at a given instruction. Slots are reused once a block ends. */
export function localName(proto: FunctionProto, slot: number, offset: number): string {
  const local = proto.locals.find((l) => l.slot === slot && l.from <= offset && offset < l.to);
  return local?.name ?? '';
}

function shorten(text: string): string {
  return text.length > 24 ? `${text.slice(0, 23)}…` : text;
}

/** Lists a function and every function inside it. */
export function printBytecode(
  proto: FunctionProto,
  globalNames: readonly string[],
  source: Source,
): string {
  const lines = [`== ${proto.name ?? 'fn'} (${proto.arity} parameters) ==`];
  let lastLine = 0;
  for (const { offset, name, operands, note } of disassemble(proto, globalNames)) {
    const { line } = source.position(proto.spans[offset]!.start);
    const shownLine = line === lastLine ? '|' : String(line);
    lastLine = line;
    const columns = [
      String(offset).padStart(5),
      shownLine.padStart(5),
      name.padEnd(14),
      operands.join(' ').padEnd(6),
      note,
    ];
    lines.push(columns.join('  ').trimEnd());
  }
  return [lines.join('\n'), ...proto.protos.map((p) => printBytecode(p, globalNames, source))].join(
    '\n\n',
  );
}
