import { type NativeContext, NativeFunction } from './callable.ts';
import { checkLength, mapKey, tooManyItems, wholeNumber } from './operators.ts';
import {
  describeValue,
  Fault,
  formatValue,
  MAX_ARRAY,
  type OcMap,
  type TypeName,
  typeName,
  type Value,
} from './values.ts';

export const BUILTINS: NativeFunction[] = [];

function define(
  name: string,
  arity: number | [min: number, max: number],
  call: (args: Value[], context: NativeContext) => Value,
): void {
  const [min, max] = typeof arity === 'number' ? [arity, arity] : arity;
  BUILTINS.push(new NativeFunction(name, min, max, call));
}

interface TypeOf {
  number: number;
  string: string;
  bool: boolean;
  nil: null;
  array: Value[];
  map: OcMap;
  function: Value;
}

/** The argument at `index`, which must have the given type. */
function arg<T extends TypeName>(name: string, args: Value[], index: number, type: T): TypeOf[T] {
  const value = args[index]!;
  if (typeName(value) !== type) throw wrongArgument(name, value, an(type));
  return value as TypeOf[T];
}

function an(type: TypeName): string {
  return type === 'nil' ? 'nil' : `${type === 'array' ? 'an' : 'a'} ${type}`;
}

function wrongArgument(name: string, value: Value, expected: string): Fault {
  return new Fault(`${name} needs ${expected}, but got ${describeValue(value)}`);
}

// Output and types

define('print', [0, Infinity], (args, context) => {
  const line = checkLength(args.map(formatValue).join(' '));
  context.charge(line.length);
  context.write(`${line}\n`);
  return null;
});
define('str', 1, ([value]) => formatValue(value!));
define('num', 1, (args) => {
  const text = arg('num', args, 0, 'string').trim();
  return /^[+-]?[0-9]+(\.[0-9]+)?([eE][+-]?[0-9]+)?$/.test(text) ? Number(text) : null;
});
define('type', 1, ([value]) => typeName(value!));
define('fail', 1, ([value]) => {
  throw new Fault(formatValue(value!));
});
define('assert', [1, 2], (args) => {
  if (!arg('assert', args, 0, 'bool')) {
    throw new Fault(args.length > 1 ? formatValue(args[1]!) : 'assertion failed');
  }
  return null;
});

// Arrays, maps and strings

define('len', 1, ([value]) => {
  if (typeof value === 'string' || Array.isArray(value)) return value.length;
  if (value instanceof Map) return value.size;
  throw wrongArgument('len', value!, 'a string, an array or a map');
});
define('push', 2, (args) => {
  const array = arg('push', args, 0, 'array');
  if (array.length >= MAX_ARRAY) throw tooManyItems();
  array.push(args[1]!);
  return null;
});
define('pop', 1, (args) => {
  const array = arg('pop', args, 0, 'array');
  if (array.length === 0) throw new Fault('cannot pop from an empty array');
  return array.pop()!;
});
define('insert', 3, (args, context) => {
  const array = arg('insert', args, 0, 'array');
  const index = wholeNumber(args[1]!, 'an array index');
  if (index < 0 || index > array.length) {
    throw new Fault(`cannot insert at ${index} in an array of length ${array.length}`);
  }
  if (array.length >= MAX_ARRAY) throw tooManyItems();
  context.charge(array.length - index);
  array.splice(index, 0, args[2]!);
  return null;
});
define('remove', 2, (args, context) => {
  const target = args[0]!;
  if (target instanceof Map) {
    const key = mapKey(args[1]!);
    const value = target.get(key);
    if (value === undefined) throw new Fault(`the map has no key ${JSON.stringify(key)}`);
    target.delete(key);
    return value;
  }
  if (!Array.isArray(target)) throw wrongArgument('remove', target, 'an array or a map');
  const index = wholeNumber(args[1]!, 'an array index');
  if (index < 0 || index >= target.length) {
    throw new Fault(`index ${index} is outside an array of length ${target.length}`);
  }
  context.charge(target.length - index);
  return target.splice(index, 1)[0]!;
});
define('get', [2, 3], (args) => {
  const target = args[0]!;
  let value: Value | undefined;
  if (target instanceof Map) value = target.get(mapKey(args[1]!));
  else if (Array.isArray(target)) value = target[wholeNumber(args[1]!, 'an array index')];
  else throw wrongArgument('get', target, 'an array or a map');
  // A key that is present with the value nil is not the same as a missing key.
  return value === undefined ? (args[2] ?? null) : value;
});
define('has', 2, (args, context) => {
  const [target, wanted] = args as [Value, Value];
  if (target instanceof Map) return target.has(mapKey(wanted));
  if (Array.isArray(target)) {
    context.charge(target.length);
    return target.includes(wanted);
  }
  if (typeof target === 'string') {
    context.charge(target.length);
    return target.includes(arg('has', args, 1, 'string'));
  }
  throw wrongArgument('has', target, 'a map, an array or a string');
});
define('find', 2, (args, context) => {
  const target = args[0]!;
  if (Array.isArray(target)) {
    context.charge(target.length);
    const index = target.indexOf(args[1]!);
    return index < 0 ? null : index;
  }
  const text = arg('find', args, 0, 'string');
  context.charge(text.length);
  const index = text.indexOf(arg('find', args, 1, 'string'));
  return index < 0 ? null : index;
});
define('keys', 1, (args, context) => list([...arg('keys', args, 0, 'map').keys()], context));
define('values', 1, (args, context) => list([...arg('values', args, 0, 'map').values()], context));
define('range', [1, 2], (args, context) => {
  const from = args.length > 1 ? wholeNumber(args[0]!, 'the start of a range') : 0;
  const to = wholeNumber(args[args.length - 1]!, 'the end of a range');
  if (to - from > MAX_ARRAY) throw tooManyItems();
  return list(
    Array.from({ length: Math.max(0, to - from) }, (_, i) => from + i),
    context,
  );
});
define('slice', [2, 3], (args, context) => {
  const target = args[0]!;
  if (typeof target !== 'string' && !Array.isArray(target)) {
    throw wrongArgument('slice', target, 'an array or a string');
  }
  const from = wholeNumber(args[1]!, 'the start of a slice');
  const to = args.length > 2 ? wholeNumber(args[2]!, 'the end of a slice') : target.length;
  context.charge(target.length);
  return target.slice(from, to);
});
define('reverse', 1, (args, context) =>
  list(arg('reverse', args, 0, 'array').toReversed(), context),
);
define('sort', 1, (args, context) => {
  const array = arg('sort', args, 0, 'array');
  const type = array.length > 0 ? typeName(array[0]!) : 'number';
  if (type !== 'number' && type !== 'string') {
    throw new Fault(`cannot sort ${an(type)}`, 'use sort_by(array, fn(item) => key)');
  }
  const odd = array.find((item) => typeName(item) !== type);
  if (odd !== undefined) throw new Fault(`cannot sort ${an(type)} with ${describeValue(odd)}`);
  context.charge(array.length * 16);
  if (type === 'number') return (array as number[]).toSorted((a, b) => a - b);
  return (array as string[]).toSorted((a, b) => (a < b ? -1 : a > b ? 1 : 0));
});
define('join', [1, 2], (args, context) => {
  const array = arg('join', args, 0, 'array');
  const separator = args.length > 1 ? arg('join', args, 1, 'string') : '';
  let text = '';
  array.forEach((item, i) => {
    text = checkLength(text + (i > 0 ? separator : '') + formatValue(item));
  });
  context.charge(text.length);
  return text;
});
define('split', 2, (args, context) => {
  const parts = arg('split', args, 0, 'string').split(arg('split', args, 1, 'string'));
  if (parts.length > MAX_ARRAY) throw tooManyItems();
  return list(parts, context);
});
define('replace', 3, (args, context) => {
  const text = arg('replace', args, 0, 'string');
  const from = arg('replace', args, 1, 'string');
  const to = arg('replace', args, 2, 'string');
  if (from === '') throw new Fault('replace needs a non-empty string to look for');
  const pieces = text.split(from);
  const length = text.length + (pieces.length - 1) * (to.length - from.length);
  context.charge(text.length + length);
  // Check before building the result, which could be far longer than both inputs.
  if (length > MAX_ARRAY * 16) throw new Fault('the result of replace is too long');
  return pieces.join(to);
});
define('upper', 1, (args) => arg('upper', args, 0, 'string').toUpperCase());
define('lower', 1, (args) => arg('lower', args, 0, 'string').toLowerCase());
define('trim', 1, (args) => arg('trim', args, 0, 'string').trim());

// Numbers

for (const name of ['floor', 'ceil', 'abs', 'sqrt', 'sin', 'cos'] as const) {
  define(name, 1, (args) => Math[name](arg(name, args, 0, 'number')));
}
define('round', 1, (args) => {
  // Halves round away from zero, unlike Math.round, which rounds -2.5 to -2.
  const value = arg('round', args, 0, 'number');
  return Math.sign(value) * Math.round(Math.abs(value));
});
define('pow', 2, (args) => arg('pow', args, 0, 'number') ** arg('pow', args, 1, 'number'));
for (const name of ['min', 'max'] as const) {
  define(name, [1, Infinity], (args) => {
    const numbers = args.length === 1 && Array.isArray(args[0]) ? args[0] : args;
    if (numbers.length === 0) throw new Fault(`${name} needs at least one number`);
    let best = arg(name, numbers, 0, 'number');
    for (let i = 1; i < numbers.length; i++)
      best = Math[name](best, arg(name, numbers, i, 'number'));
    return best;
  });
}
define('random', 0, (_, context) => context.random());
define('clock', 0, (_, context) => context.clock());

function list(items: Value[], context: NativeContext): Value[] {
  context.charge(items.length);
  return items;
}
