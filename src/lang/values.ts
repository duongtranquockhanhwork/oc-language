import type { Callable } from './callable.ts';

/** Every value a program can hold. Numbers, strings, booleans and nil are plain JavaScript values. */
export type Value = number | string | boolean | null | Value[] | OcMap | Callable;

export type MapKey = number | string | boolean;
export type OcMap = Map<MapKey, Value>;

export const MAX_STRING = 1 << 24;
export const MAX_ARRAY = 1 << 20;

/**
 * An error raised by an operation that does not know where in the source it is. The VM and the
 * tree-walking interpreter catch it and attach the position.
 */
export class Fault extends Error {
  readonly hint: string | undefined;
  /** What the program itself passed to `fail`. */
  readonly value: Value;

  constructor(message: string, hint?: string, value: Value = null) {
    super(message);
    this.hint = hint;
    this.value = value;
  }
}

/** What `catch error` receives. */
export function errorValue(message: string, line: number, value: Value): OcMap {
  return new Map<MapKey, Value>([
    ['message', message],
    ['line', line],
    ['value', value],
  ]);
}

export type TypeName = 'number' | 'string' | 'bool' | 'nil' | 'array' | 'map' | 'function';

export function typeName(value: Value): TypeName {
  switch (typeof value) {
    case 'number':
      return 'number';
    case 'string':
      return 'string';
    case 'boolean':
      return 'bool';
  }
  if (value === null) return 'nil';
  if (Array.isArray(value)) return 'array';
  if (value instanceof Map) return 'map';
  return 'function';
}

/** For error messages: "a number", "an array", "nil". */
export function describeValue(value: Value): string {
  const type = typeName(value);
  if (type === 'nil') return 'nil';
  return `${type === 'array' ? 'an' : 'a'} ${type}`;
}

const MAX_FORMAT_ITEMS = 1000;
const MAX_FORMAT_DEPTH = 20;

/** The text `print` and `str` produce. Long, deep and self-containing values are cut short. */
export function formatValue(value: Value): string {
  if (typeof value === 'string') return value;
  return new Formatter().format(value);
}

/** Like `formatValue`, but strings get quotes. */
export function inspectValue(value: Value): string {
  return new Formatter().format(value);
}

class Formatter {
  private budget = MAX_FORMAT_ITEMS;
  private readonly open: Value[] = [];

  format(value: Value): string {
    this.budget--;
    if (typeof value === 'string') return quote(value);
    if (value === null) return 'nil';
    if (typeof value !== 'object') return String(value);
    if (Array.isArray(value)) {
      return this.nested(value, '[', ']', value, (item) => this.format(item));
    }
    if (value instanceof Map) {
      return this.nested(value, '{', '}', value, ([key, item]) => {
        const name = typeof key === 'string' && /^[\p{L}_][\p{L}\p{M}\p{N}_]*$/u.test(key);
        return `${name ? key : inspectValue(key)}: ${this.format(item)}`;
      });
    }
    return value.name === null ? '<fn>' : `<fn ${value.name}>`;
  }

  private nested<T>(
    value: Value,
    open: string,
    close: string,
    items: Iterable<T>,
    format: (item: T) => string,
  ): string {
    if (this.open.includes(value) || this.open.length >= MAX_FORMAT_DEPTH) {
      return `${open}...${close}`;
    }
    this.open.push(value);
    const parts: string[] = [];
    for (const item of items) {
      if (this.budget <= 0) {
        parts.push('...');
        break;
      }
      parts.push(format(item));
    }
    this.open.pop();
    return open + parts.join(', ') + close;
  }
}

function quote(text: string): string {
  const escaped = text
    .replaceAll('\\', '\\\\')
    .replaceAll('"', '\\"')
    .replaceAll('\n', '\\n')
    .replaceAll('\t', '\\t')
    .replaceAll('\r', '\\r')
    .replaceAll('${', '\\${');
  return `"${escaped}"`;
}
