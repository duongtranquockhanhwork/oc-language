import { Random } from '../src/lang/random.ts';

type Type = 'num' | 'bool' | 'str' | 'list' | 'map';
const TYPES: Type[] = ['num', 'num', 'num', 'bool', 'str', 'list', 'map'];

interface Variable {
  name: string;
  type: Type;
}

interface FunctionInfo {
  name: string;
  params: Type[];
  returns: Type;
}

/**
 * Writes random programs that always end: loops count, and functions only call earlier ones. Types
 * mostly match, because otherwise nearly every program would stop at its first line, but now and
 * then one is wrong on purpose. Names are reused heavily to provoke shadowing.
 */
export function generateProgram(seed: number): string {
  return new Generator(seed).program();
}

class Generator {
  private readonly random: Random;
  private readonly out: string[] = [];
  private indent = 0;
  /** Innermost scope last. */
  private scopes: Variable[][] = [[]];
  private functions: FunctionInfo[] = [];
  private loopDepth = 0;
  private returnType: Type | null = null;
  private budget = 60;

  constructor(seed: number) {
    this.random = new Random(seed);
  }

  program(): string {
    this.statements(6 + this.int(10));
    for (const { name } of this.scopes[0]!) this.line(`print("${name}", ${name})`);
    return this.out.join('\n');
  }

  private statements(count: number): void {
    for (let i = 0; i < count && this.budget > 0; i++) this.statement();
  }

  private statement(): void {
    this.budget--;
    const roll = this.int(100);
    if (roll < 24) return this.declaration();
    if (roll < 42) return this.assignment();
    if (roll < 52) return this.line(`print(${this.expr(this.type())}, ${this.expr(this.type())})`);
    if (roll < 62) return this.ifStatement();
    if (roll < 72) return this.forStatement();
    if (roll < 77) return this.whileStatement();
    if (roll < 87) return this.functionDeclaration();
    if (roll < 90) return this.closures();
    if (roll < 92) return this.block('{', [], () => this.statements(1 + this.int(3)));
    if (roll < 95) return this.tryStatement();
    if (this.loopDepth > 0 && roll < 98) return this.line(this.pick(['break', 'continue']));
    if (this.returnType) return this.line(`return ${this.expr(this.returnType)}`);
    return this.line(`print(${this.expr('num')})`);
  }

  private declaration(): void {
    const type = this.type();
    const value = this.expr(type);
    const name = this.freshName();
    this.line(`let ${name} = ${value}`);
    this.scopes.at(-1)!.push({ name, type });
  }

  private assignment(): void {
    const type = this.type();
    const target = this.variable(type);
    if (!target) return this.declaration();
    if (type === 'num') {
      return this.line(`${target} ${this.pick(['=', '+=', '-=', '*='])} ${this.expr('num', 1)}`);
    }
    if (type === 'list' && this.chance(0.7)) {
      return this.line(
        this.chance(0.5)
          ? `push(${target}, ${this.expr('num', 1)})`
          : `if len(${target}) > 0 { ${target}[${this.int(5)} % len(${target})] ${this.pick(['=', '+=', '-='])} ${this.expr('num', 1)} }`,
      );
    }
    if (type === 'map' && this.chance(0.7)) {
      return this.line(`${target}.${this.pick(['a', 'b'])} += ${this.expr('num', 1)}`);
    }
    return this.line(`${target} = ${this.expr(type)}`);
  }

  private ifStatement(): void {
    this.block(`if ${this.expr('bool')} {`, [], () => this.statements(1 + this.int(3)));
    if (this.chance(0.4)) {
      this.out[this.out.length - 1] += ` else if ${this.expr('bool')} {`;
      this.block('', [], () => this.statements(1 + this.int(2)));
    }
    if (this.chance(0.5)) {
      this.out[this.out.length - 1] += ' else {';
      this.block('', [], () => this.statements(1 + this.int(3)));
    }
  }

  /** Errors, `break`, `continue` and `return` can all leave the block early, closures and all. */
  private tryStatement(): void {
    this.block('try {', [], () => {
      this.statements(1 + this.int(3));
      if (this.chance(0.3)) this.line(`fail(${this.expr(this.type(), 1)})`);
      if (this.chance(0.3)) this.line(`print(${this.expr('num', 1)} + ${this.expr('str', 1)})`);
      this.statements(this.int(3));
    });
    this.out[this.out.length - 1] += this.chance(0.8) ? ' catch e {' : ' catch {';
    const named = this.out.at(-1)!.endsWith('e {');
    this.block('', [], () => {
      if (named) this.line('print(e.message, e.line, e.value)');
      this.statements(this.int(3));
    });
  }

  private forStatement(): void {
    if (this.loopDepth >= 2) return this.declaration();
    const [first, second] = [this.pick(['i', 'x']), this.pick(['v', 'w'])];
    const pair = this.chance(0.3);
    const names = pair ? `${first}, ${second}` : first;
    const source = this.pick<[string, Type, Type]>([
      [`${this.int(3)}..${this.int(6)}`, 'num', 'num'],
      // A copy, so that a loop that pushes to its own list still ends.
      [`slice(${this.expr('list', 1)}, 0, 4)`, 'num', 'num'],
      [this.expr('map', 1), 'str', 'num'],
      [`slice(${this.expr('str', 1)}, 0, 4)`, pair ? 'num' : 'str', 'str'],
    ]);
    const variables: Variable[] = [{ name: first, type: source[1] }];
    if (pair) variables.push({ name: second, type: source[2] });
    this.loop(`for ${names} in ${source[0]} {`, variables);
  }

  private whileStatement(): void {
    if (this.loopDepth >= 2) return this.declaration();
    // Its own block and a name nothing else assigns to, so the loop always ends.
    const counter = `n${this.budget}`;
    this.line(`{ let ${counter} = 0`);
    this.loop(`while ${counter} < ${1 + this.int(5)} {`, [], `${counter} += 1`);
    this.line('}');
  }

  private loop(header: string, variables: Variable[], first?: string): void {
    this.loopDepth++;
    this.block(header, variables, () => {
      if (first) this.line(first);
      this.statements(1 + this.int(4));
    });
    this.loopDepth--;
  }

  private functionDeclaration(): void {
    if (this.functions.length > 6) return this.declaration();
    const name = `f${this.functions.length}${this.budget}`;
    const params = Array.from({ length: this.int(3) }, () => this.type());
    const names = ['a', 'b', 'c'].slice(0, params.length);
    const info: FunctionInfo = { name, params, returns: this.type() };
    const recursive = params[0] === 'num' && this.chance(0.4);
    this.functionBody(`fn ${name}(${names.join(', ')}) {`, names, info, () => {
      if (!recursive) return;
      // Counts down in a variable of its own, so the recursion always ends.
      this.line(`if a <= 0 or a > 6 { return ${this.expr(info.returns, 1)} }`);
      const rest = params.slice(1).map((type) => `, ${this.expr(type, 1)}`);
      this.line(`let deeper = ${name}(floor(a) - 1${rest.join('')})`);
      this.scopes.at(-1)!.push({ name: 'deeper', type: info.returns });
    });
    this.functions.push(info);
  }

  /** Several closures over one variable, called while it is alive and after it is gone. */
  private closures(): void {
    if (this.functions.length > 6 || this.loopDepth > 0) return this.declaration();
    const id = this.budget;
    this.line(`fn make${id}(a) {`);
    this.indent++;
    this.line(`let shared = ${this.expr('num', 1)}`);
    this.line(`let add = fn(x) { shared += x + a`);
    this.line(`  return shared }`);
    this.line('for i in 0..3 { let old = add\n add = fn(x) => old(x + i) * 2 }');
    if (this.chance(0.5)) this.line('add(1)');
    this.line('shared += 1');
    this.line('return [add, fn(x) { a += x\n return shared + a }]');
    this.indent--;
    this.line('}');
    this.line(`let both${id} = make${id}(${this.expr('num', 1)})`);
    this.line(`print(both${id}[0](1), both${id}[1](2), both${id}[0](3))`);
  }

  private functionBody(
    header: string,
    names: string[],
    info: FunctionInfo,
    before: () => void,
  ): void {
    const outer = { loopDepth: this.loopDepth, returnType: this.returnType };
    // Counts as nested in a loop, to keep the running time of calls inside loops down.
    this.loopDepth = 0;
    this.returnType = info.returns;
    const variables = names.map((name, i) => ({ name, type: info.params[i]! }));
    this.block(header, variables, () => {
      before();
      this.statements(1 + this.int(4));
      this.line(`return ${this.expr(info.returns)}`);
    });
    Object.assign(this, outer);
  }

  private block(header: string, variables: Variable[], body: () => void): void {
    if (header) this.line(header);
    this.indent++;
    this.scopes.push([...variables]);
    const known = this.functions.length;
    body();
    // Functions declared inside are out of scope from here on.
    this.functions.length = Math.min(known, this.functions.length);
    this.scopes.pop();
    this.indent--;
    this.line('}');
  }

  // Expressions

  private expr(type: Type, depth = 3): string {
    if (this.chance(0.004)) return this.expr(this.type(), 0);
    const call = depth > 0 && this.chance(0.12) && this.call(type, depth);
    if (call) return call;
    if (depth <= 0 || this.chance(0.3)) return this.leaf(type);
    const sub = (t: Type) => this.expr(t, depth - 1);
    if (this.chance(0.06)) return `if ${sub('bool')} { ${sub(type)} } else { ${sub(type)} }`;
    switch (type) {
      case 'num':
        return this.pick([
          () => `(${sub('num')} ${this.pick(['+', '-', '*'])} ${sub('num')})`,
          () => `${sub('num')} ${this.pick(['+', '-'])} ${this.leaf('num')}`,
          () => `(${sub('num')} ${this.pick(['/', '%'])} ${1 + this.int(5)})`,
          () => `-${this.leaf('num')}`,
          () => `len(${sub(this.pick(['str', 'list', 'map']))})`,
          () => `sum(map(${sub('list')}, fn(x) => x * ${this.leaf('num')}))`,
          () => `get(${sub('list')}, ${this.int(4)}, ${this.leaf('num')})`,
          () => `${sub('map')}.${this.pick(['a', 'b'])}`,
          () => `(fn(x) => x + ${this.leaf('num')})(${sub('num')})`,
        ])();
      case 'bool':
        return this.pick([
          () => `(${sub('num')} ${this.pick(['<', '<=', '>', '>=', '==', '!='])} ${sub('num')})`,
          () => `(${sub('bool')} ${this.pick(['and', 'or'])} ${sub('bool')})`,
          () => `not ${this.leaf('bool')}`,
          () => `(${sub('str')} ${this.pick(['<', '=='])} ${sub('str')})`,
          () => `any(${sub('list')}, fn(x) => x > ${this.leaf('num')})`,
        ])();
      case 'str':
        return this.pick([
          () => `slice(${sub('str')} + ${sub('str')}, 0, 12)`,
          () => `"<\${${sub(this.type())}}>"`,
          () => `str(${sub('num')})`,
          () => `upper(${sub('str')})`,
        ])();
      case 'list':
        return this.pick([
          () => `[${sub('num')}, ${sub('num')}]`,
          () => `slice(${sub('list')} + ${sub('list')}, 0, 6)`,
          () => `filter(${sub('list')}, fn(x) => x > ${this.leaf('num')})`,
          () => `sort_by(${sub('list')}, fn(x) => -x)`,
          () => `values(${sub('map')})`,
        ])();
      case 'map':
        return `{a: ${sub('num')}, b: ${sub('num')}}`;
    }
  }

  private leaf(type: Type): string {
    const variable = this.chance(0.75) && this.variable(type);
    if (variable) return variable;
    switch (type) {
      case 'num':
        return this.pick(['0', '1', '2', '3', '7', '0.5', '10']);
      case 'bool':
        return this.pick(['true', 'false']);
      case 'str':
        return this.pick(['""', '"a"', '"ốc"', '"xyz"']);
      case 'list':
        return this.pick(['[]', '[1]', '[3, 1, 2]']);
      case 'map':
        return `{a: ${this.int(9)}, b: ${this.int(9)}}`;
    }
  }

  private call(type: Type, depth: number): string | null {
    const options = this.functions.filter((f) => f.returns === type);
    if (options.length === 0) return null;
    const { name, params } = this.pick(options);
    return `${name}(${params.map((p) => this.expr(p, depth - 2)).join(', ')})`;
  }

  /** A visible variable of the given type, not hidden by an inner one of another type. */
  private variable(type: Type): string | null {
    const visible = new Map<string, Type>();
    for (const scope of this.scopes) for (const v of scope) visible.set(v.name, v.type);
    const names = [...visible].filter(([, t]) => t === type).map(([name]) => name);
    return names.length > 0 ? this.pick(names) : null;
  }

  private freshName(): string {
    const taken = new Set(this.scopes.at(-1)!.map((v) => v.name));
    const free = ['x', 'y', 'z', 'v', 'w', 'i', 'p', 'q'].filter((name) => !taken.has(name));
    return free.length > 0 ? this.pick(free) : `g${this.budget}`;
  }

  private type(): Type {
    return this.pick(TYPES);
  }

  private line(text: string): void {
    this.out.push('  '.repeat(this.indent) + text);
  }

  private int(limit: number): number {
    return Math.floor(this.random.next() * limit);
  }

  private chance(probability: number): boolean {
    return this.random.next() < probability;
  }

  private pick<T>(items: readonly T[]): T {
    return items[this.int(items.length)]!;
  }
}
