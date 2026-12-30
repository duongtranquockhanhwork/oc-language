import type { BinaryOperator } from './ast.ts';
import {
  describeValue,
  Fault,
  formatValue,
  MAX_ARRAY,
  MAX_STRING,
  type MapKey,
  type OcMap,
  type Value,
} from './values.ts';

const VERBS = { '+': 'add', '-': 'subtract', '*': 'multiply', '/': 'divide', '%': 'divide' };

export function binary(op: BinaryOperator, a: Value, b: Value): Value {
  switch (op) {
    case '==':
      return a === b;
    case '!=':
      return a !== b;
    case '+':
      return add(a, b);
    case '<':
    case '<=':
    case '>':
    case '>=':
      return compare(op, a, b);
  }
  if (typeof a !== 'number' || typeof b !== 'number') {
    throw new Fault(`cannot ${VERBS[op]} ${describeValue(a)} and ${describeValue(b)}`);
  }
  switch (op) {
    case '-':
      return a - b;
    case '*':
      return a * b;
    case '/':
      if (b === 0) throw new Fault('division by zero');
      return a / b;
    case '%':
      if (b === 0) throw new Fault('division by zero');
      return modulo(a, b);
  }
}

/** The result has the sign of the divisor, so `i % n` is a valid index even when `i` is negative. */
export function modulo(a: number, b: number): number {
  const rest = a % b;
  return rest !== 0 && rest < 0 !== b < 0 ? rest + b : rest;
}

function add(a: Value, b: Value): Value {
  if (typeof a === 'number' && typeof b === 'number') return a + b;
  if (typeof a === 'string' && typeof b === 'string') return checkLength(a + b);
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length + b.length > MAX_ARRAY) throw tooManyItems();
    return a.concat(b);
  }
  const hasString = typeof a === 'string' || typeof b === 'string';
  throw new Fault(
    `cannot add ${describeValue(a)} and ${describeValue(b)}`,
    hasString ? 'convert with str(value), or write "text ${value}"' : undefined,
  );
}

function compare(op: '<' | '<=' | '>' | '>=', a: Value, b: Value): boolean {
  const comparable =
    (typeof a === 'number' && typeof b === 'number') ||
    (typeof a === 'string' && typeof b === 'string');
  if (!comparable) {
    throw new Fault(
      `cannot compare ${describeValue(a)} with ${describeValue(b)}`,
      `'${op}' works on two numbers or two strings`,
    );
  }
  switch (op) {
    case '<':
      return a < b;
    case '<=':
      return a <= b;
    case '>':
      return a > b;
    case '>=':
      return a >= b;
  }
}

export function negate(value: Value): number {
  if (typeof value !== 'number') throw new Fault(`cannot negate ${describeValue(value)}`);
  return -value;
}

/** Conditions must be true or false: nothing else counts as either. */
export function truth(value: Value): boolean {
  if (typeof value === 'boolean') return value;
  throw new Fault(
    `expected true or false, but got ${describeValue(value)}`,
    'compare explicitly, for example: x != nil or len(list) > 0',
  );
}

export function interpolate(parts: Value[]): string {
  let text = '';
  for (const part of parts) text = checkLength(text + formatValue(part));
  return text;
}

export function getIndex(target: Value, index: Value): Value {
  if (Array.isArray(target)) return target[arrayIndex(target, index)]!;
  if (target instanceof Map) {
    const value = target.get(mapKey(index));
    if (value === undefined) {
      throw new Fault(
        `the map has no key ${JSON.stringify(index)}`,
        'use get(map, key, default) when a key may be missing',
      );
    }
    return value;
  }
  if (typeof target === 'string') {
    const position = wholeNumber(index, 'a string index');
    if (position < 0 || position >= target.length) {
      throw new Fault(`index ${position} is outside a string of length ${target.length}`);
    }
    return target[position]!;
  }
  throw noIndex(target, index);
}

export function setIndex(target: Value, index: Value, value: Value): void {
  if (Array.isArray(target)) target[arrayIndex(target, index)] = value;
  else if (target instanceof Map) target.set(mapKey(index), value);
  else if (typeof target === 'string') throw new Fault('strings cannot be changed in place');
  else throw noIndex(target, index);
}

function noIndex(target: Value, index: Value): Fault {
  if (typeof index === 'string') {
    return new Fault(`cannot look up ${JSON.stringify(index)} in ${describeValue(target)}`);
  }
  return new Fault(`cannot index ${describeValue(target)}`);
}

function arrayIndex(array: Value[], index: Value): number {
  if (typeof index === 'string') {
    const hint = index === 'length' ? 'use len(array)' : undefined;
    throw new Fault(`an array has no field ${JSON.stringify(index)}`, hint);
  }
  const position = wholeNumber(index, 'an array index');
  if (position < 0 || position >= array.length) {
    throw new Fault(
      `index ${position} is outside an array of length ${array.length}`,
      position === array.length ? 'the first index is 0; use push(array, value) to add' : undefined,
    );
  }
  return position;
}

export function mapKey(key: Value): MapKey {
  if (typeof key === 'string' || typeof key === 'number' || typeof key === 'boolean') return key;
  throw new Fault(`${describeValue(key)} cannot be a map key`, 'use a string, a number or a bool');
}

export function wholeNumber(value: Value, what: string): number {
  if (typeof value !== 'number') {
    throw new Fault(`${what} must be a number, not ${describeValue(value)}`);
  }
  if (!Number.isSafeInteger(value)) throw new Fault(`${what} must be a whole number, not ${value}`);
  return value;
}

export function checkLength(text: string): string {
  if (text.length > MAX_STRING) throw new Fault(`string is longer than ${MAX_STRING} characters`);
  return text;
}

export function tooManyItems(): Fault {
  return new Fault(`array has more than ${MAX_ARRAY} items`);
}

/** Drives a `for` loop. Both interpreters use it, but each has its own loop around it. */
export class LoopCursor {
  /** What one loop variable receives, or the second of two. */
  item: Value = null;
  /** The first of two loop variables: an index, or a key of a map. */
  key: Value = null;
  private position = -1;
  private source: Value[] | string | OcMap | null;
  private keys: MapKey[] = [];
  private readonly from: number = 0;
  private readonly to: number = 0;

  constructor(source: Value, range?: { from: Value; to: Value }) {
    if (range) {
      this.source = null;
      this.from = wholeNumber(range.from, 'the start of a range');
      this.to = wholeNumber(range.to, 'the end of a range');
      return;
    }
    if (!Array.isArray(source) && typeof source !== 'string' && !(source instanceof Map)) {
      const hint = typeof source === 'number' ? 'to count, write: for i in 0..10' : undefined;
      throw new Fault(`cannot loop over ${describeValue(source)}`, hint);
    }
    this.source = source;
    // The keys are copied, so that changing the map inside the loop is safe.
    if (source instanceof Map) this.keys = [...source.keys()];
  }

  advance(): boolean {
    this.position++;
    const { source, position } = this;
    if (source === null) {
      if (this.from + position >= this.to) return false;
      this.item = this.from + position;
      this.key = position;
      return true;
    }
    if (source instanceof Map) {
      while (this.position < this.keys.length && !source.has(this.keys[this.position]!)) {
        this.position++;
      }
      if (this.position >= this.keys.length) return false;
      this.key = this.keys[this.position]!;
      this.item = source.get(this.key)!;
      return true;
    }
    if (position >= source.length) return false;
    this.key = position;
    this.item = source[position]!;
    return true;
  }

  /** With one loop variable, a map gives its keys and everything else its items. */
  get single(): Value {
    return this.source instanceof Map ? this.key : this.item;
  }

  /** How far the loop has come, for the debugger: "round 2 of 5". */
  get progress(): string {
    const { source, position } = this;
    if (position < 0) return 'not started';
    const rounds =
      source instanceof Map ? this.keys.length : (source?.length ?? this.to - this.from);
    return `round ${position + 1} of ${rounds}`;
  }

  /** The same position in a copy of the value that is being looped over. */
  copyWith(copy: (value: Value) => Value): LoopCursor {
    const cursor = new LoopCursor(null, { from: this.from, to: this.to });
    cursor.source = copy(this.source) as LoopCursor['source'];
    cursor.keys = this.keys;
    cursor.position = this.position;
    cursor.key = this.key;
    cursor.item = copy(this.item);
    return cursor;
  }
}
