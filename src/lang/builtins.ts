import { type NativeContext, NativeFunction } from './callable.ts';
import { checkLength, mapKey, tooManyItems, wholeNumber } from './operators.ts';
import {
  describeValue,
  Fault,
  formatValue,
  MAX_ARRAY,
  MAX_STRING,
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

// Output, input and types

define('print', [0, Infinity], (args, context) => {
  const line = checkLength(args.map(formatValue).join(' '));
  context.charge(line.length);
  context.write(`${line}\n`);
  return null;
});
define('input', [0, 1], (args, context) => {
  return context.readLine(args.length > 0 ? formatValue(args[0]!) : '');
});
define('str', 1, ([value]) => formatValue(value!));
define('num', 1, (args) => {
  const text = arg('num', args, 0, 'string').trim();
  return /^[+-]?[0-9]+(\.[0-9]+)?([eE][+-]?[0-9]+)?$/.test(text) ? Number(text) : null;
});
define('type', 1, ([value]) => typeName(value!));
define('fail', 1, ([value]) => {
  // An error that was caught can be passed on as it is.
  const caught = value instanceof Map ? value.get('message') : undefined;
  throw new Fault(typeof caught === 'string' ? caught : formatValue(value!), undefined, value!);
});
define('assert', [1, 2], (args) => {
  if (!arg('assert', args, 0, 'bool')) {
    throw new Fault(args.length > 1 ? formatValue(args[1]!) : 'assertion failed');
  }
  return null;
});

define('equal', 2, ([a, b], context) => equal(a!, b!, context));
define('copy', 1, ([value], context) => {
  if (Array.isArray(value)) return list([...value], context);
  if (!(value instanceof Map)) throw wrongArgument('copy', value!, 'an array or a map');
  context.charge(value.size);
  return new Map(value);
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
define('range', [1, 3], (args, context) => {
  const from = args.length > 1 ? wholeNumber(args[0]!, 'the start of a range') : 0;
  const to = wholeNumber(args.length > 1 ? args[1]! : args[0]!, 'the end of a range');
  const step = args.length > 2 ? wholeNumber(args[2]!, 'the step of a range') : 1;
  if (step === 0) throw new Fault('the step of a range cannot be 0');
  const length = Math.max(0, Math.ceil((to - from) / step));
  if (length > MAX_ARRAY) throw tooManyItems();
  return list(
    Array.from({ length }, (_, i) => from + i * step),
    context,
  );
});
define('repeat', 2, (args, context) => {
  const [target, count] = [args[0]!, wholeNumber(args[1]!, 'the number of times')];
  if (count < 0) throw new Fault(`cannot repeat something ${count} times`);
  if (typeof target === 'string') {
    checkSize(target.length * count);
    context.charge(target.length * count);
    return target.repeat(count);
  }
  if (!Array.isArray(target)) throw wrongArgument('repeat', target, 'a string or an array');
  if (target.length * count > MAX_ARRAY) throw tooManyItems();
  return list(
    Array.from({ length: target.length * count }, (_, i) => target[i % target.length]!),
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
  // Checked before building the result, which could be far longer than both inputs.
  checkSize(length);
  return pieces.join(to);
});
define('upper', 1, (args) => arg('upper', args, 0, 'string').toUpperCase());
define('lower', 1, (args) => arg('lower', args, 0, 'string').toLowerCase());
define('trim', 1, (args) => arg('trim', args, 0, 'string').trim());
define('starts_with', 2, (args) =>
  arg('starts_with', args, 0, 'string').startsWith(arg('starts_with', args, 1, 'string')),
);
define('ends_with', 2, (args) =>
  arg('ends_with', args, 0, 'string').endsWith(arg('ends_with', args, 1, 'string')),
);
for (const name of ['pad_left', 'pad_right'] as const) {
  define(name, [2, 3], (args, context) => {
    const text = arg(name, args, 0, 'string');
    const width = wholeNumber(args[1]!, 'the width');
    const fill = args.length > 2 ? arg(name, args, 2, 'string') : ' ';
    checkSize(width);
    context.charge(Math.max(0, width));
    return name === 'pad_left' ? text.padStart(width, fill) : text.padEnd(width, fill);
  });
}
define('code', 1, (args) => {
  const code = arg('code', args, 0, 'string').codePointAt(0);
  if (code === undefined) throw new Fault('code needs a character, but got an empty string');
  return code;
});
define('char', 1, (args) => {
  const code = wholeNumber(args[0]!, 'a character code');
  if (code < 0 || code > 0x10ffff) throw new Fault(`there is no character with the code ${code}`);
  return String.fromCodePoint(code);
});

// Numbers

for (const name of ['floor', 'ceil', 'abs', 'sin', 'cos'] as const) {
  define(name, 1, (args) => Math[name](arg(name, args, 0, 'number')));
}
define('round', [1, 2], (args) => {
  const value = arg('round', args, 0, 'number');
  const digits = args.length > 1 ? wholeNumber(args[1]!, 'the number of digits') : 0;
  if (digits < 0 || digits > 15) throw new Fault('round can keep 0 to 15 digits');
  return Math.sign(value) * roundHalfUp(Math.abs(value), digits);
});
// These have no answer for some numbers. JavaScript would carry on with "not a number".
define('sqrt', 1, (args) => {
  const value = arg('sqrt', args, 0, 'number');
  if (value < 0) throw new Fault(`${value} has no square root`);
  return Math.sqrt(value);
});
define('pow', 2, (args) => {
  const [base, exponent] = [arg('pow', args, 0, 'number'), arg('pow', args, 1, 'number')];
  if (base === 0 && exponent < 0) throw new Fault('division by zero');
  const result = base ** exponent;
  if (Number.isNaN(result)) throw new Fault(`${base} has no power ${exponent}`);
  return result;
});
define('log', [1, 2], (args) => {
  const value = arg('log', args, 0, 'number');
  if (value <= 0) throw new Fault(`${value} has no logarithm`);
  if (args.length === 1) return Math.log(value);
  const base = arg('log', args, 1, 'number');
  if (base <= 0 || base === 1) throw new Fault(`${base} cannot be the base of a logarithm`);
  if (base === 10) return Math.log10(value);
  return base === 2 ? Math.log2(value) : Math.log(value) / Math.log(base);
});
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
define('random', [0, 1], (args, context) => {
  if (args.length === 0) return context.random();
  const limit = wholeNumber(args[0]!, 'the limit');
  if (limit < 1) throw new Fault('random needs a limit of at least 1');
  return Math.floor(context.random() * limit);
});
define('clock', 0, (_, context) => context.clock());

function list(items: Value[], context: NativeContext): Value[] {
  context.charge(items.length);
  return items;
}

function checkSize(length: number): void {
  if (length > MAX_STRING) throw new Fault(`string is longer than ${MAX_STRING} characters`);
}

/** Works on the decimal digits, so that 1.005 becomes 1.01 although it is stored as 1.00499... */
function roundHalfUp(value: number, digits: number): number {
  const text = String(value);
  if (/[a-z]/.test(text)) return value < 1 ? Number(value.toFixed(digits)) : value;
  const shifted = Number(`${text}e${digits}`);
  return shifted > Number.MAX_SAFE_INTEGER ? value : Number(`${Math.round(shifted)}e-${digits}`);
}

/** Compares arrays and maps by what is in them. Keeps its own list of work: values can be deep. */
function equal(a: Value, b: Value, context: NativeContext): boolean {
  const seen = new Map<Value, Set<Value>>();
  const pairs: [Value, Value][] = [[a, b]];
  for (let pair = pairs.pop(); pair; pair = pairs.pop()) {
    const [x, y] = pair;
    if (x === y) continue;
    if (Array.isArray(x) && Array.isArray(y)) {
      if (x.length !== y.length) return false;
      // Values can contain themselves. A pair that is being compared already needs no second look.
      if (seen.get(x)?.has(y)) continue;
      seen.set(x, (seen.get(x) ?? new Set()).add(y));
      context.charge(x.length);
      for (let i = 0; i < x.length; i++) pairs.push([x[i]!, y[i]!]);
    } else if (x instanceof Map && y instanceof Map) {
      if (x.size !== y.size) return false;
      if (seen.get(x)?.has(y)) continue;
      seen.set(x, (seen.get(x) ?? new Set()).add(y));
      context.charge(x.size);
      for (const [key, value] of x) {
        const other = y.get(key);
        if (other === undefined) return false;
        pairs.push([value, other]);
      }
    } else return false;
  }
  return true;
}
