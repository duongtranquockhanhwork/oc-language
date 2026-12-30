import type { Block, Expr, FunctionNode, Program, Stmt } from './ast.ts';
import { BUILTINS } from './builtins.ts';
import {
  arityMessage,
  type NativeContext,
  NativeFunction,
  type Scope,
  TreeFunction,
} from './callable.ts';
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
import { parse } from './parser.ts';
import { PRELUDE } from './prelude.ts';
import { Random } from './random.ts';
import { type Diagnostic, runtimeError, Source, type Span } from './source.ts';
import { describeValue, errorValue, Fault, type OcMap, type Value } from './values.ts';

type Globals = Map<string, Value | undefined>;

/** How a statement ended, when it did not simply finish. */
type Completion = 'break' | 'continue' | { returned: Value } | undefined;

interface Call {
  name: string | null;
  isPrelude: boolean;
  /** What the call is doing now, for error positions. */
  span: Span;
}

export interface TreeWalkResult {
  output: string;
  result: Value;
  error: Diagnostic | null;
}

export interface TreeWalkOptions {
  seed?: number;
  maxCallDepth?: number;
  /** The lines that `input` returns, one after the other. */
  input?: string[];
}

/**
 * Runs a program by walking its syntax tree. This is the simplest correct way to run the language,
 * and much slower than the VM. It exists to check the VM: tests run the same programs on both.
 * It takes a program that already compiled, so it does not report undefined names itself.
 */
export function runTree(text: string, options: TreeWalkOptions = {}): TreeWalkResult {
  return new TreeWalker(text, options).run();
}

const NOWHERE: Span = { start: 0, end: 0 };

class TreeWalker {
  private output = '';
  private readonly prelude: Globals = new Map();
  private readonly user: Globals = new Map();
  private readonly builtins = new Map<string, Value>(BUILTINS.map((b) => [b.name, b]));
  private readonly calls: Call[] = [];
  private readonly source: Source;
  private readonly maxCallDepth: number;
  private readonly context: NativeContext;

  constructor(text: string, { seed = 0, maxCallDepth = 200, input = [] }: TreeWalkOptions) {
    this.source = new Source(text);
    this.maxCallDepth = maxCallDepth;
    const lines = [...input];
    const random = new Random(seed);
    this.context = {
      write: (text) => {
        this.output += text;
      },
      readLine: (prompt) => {
        this.output += prompt;
        return lines.shift() ?? null;
      },
      clock: () => performance.now() / 1000,
      random: () => random.next(),
      charge: () => {},
    };
  }

  run(): TreeWalkResult {
    this.program(parse(PRELUDE).program, this.prelude, 'standard library');
    this.calls.length = 0;
    try {
      const { program } = parse(this.source.text);
      const result = this.program(program, this.user, 'main program');
      return { output: this.output, result, error: null };
    } catch (error) {
      if (!(error instanceof Fault)) throw error;
      return { output: this.output, result: null, error: runtimeError(error, this.calls) };
    }
  }

  private program(program: Program, globals: Globals, name: string): Value {
    const isPrelude = globals === this.prelude;
    this.calls.push({ name, isPrelude, span: NOWHERE });
    for (const stmt of program) {
      if (stmt.kind === 'let') globals.set(stmt.binding.name, undefined);
      if (stmt.kind === 'fnDecl') {
        globals.set(stmt.binding.name, new TreeFunction(stmt.fn, null, isPrelude));
      }
    }
    let result: Value = null;
    for (const stmt of program) {
      result = null;
      if (stmt.kind === 'fnDecl') continue;
      if (stmt.kind === 'let') {
        globals.set(stmt.binding.name, this.named(stmt.value, stmt.binding.name, null));
      } else if (stmt.kind === 'expr') result = this.evaluate(stmt.expr, null);
      else this.execute(stmt, null);
    }
    return result;
  }

  // Statements

  private block(block: Block, outer: Scope | null): Completion {
    let scope = outer;
    for (const stmt of block.body) {
      // Every declaration makes a new scope that starts right here, so a closure created earlier
      // can never see it. That is lexical scoping without any analysis up front.
      if (stmt.kind === 'let') {
        const value = this.named(stmt.value, stmt.binding.name, scope);
        scope = { name: stmt.binding.name, value, parent: scope };
      } else if (stmt.kind === 'fnDecl') {
        scope = { name: stmt.binding.name, value: null, parent: scope };
        scope.value = this.closure(stmt.fn, scope);
      } else {
        const completion = this.execute(stmt, scope);
        if (completion) return completion;
      }
    }
    return undefined;
  }

  private execute(stmt: Stmt, scope: Scope | null): Completion {
    switch (stmt.kind) {
      case 'let':
      case 'fnDecl':
        throw new Error('declarations are handled by block()');
      case 'expr':
        this.evaluate(stmt.expr, scope);
        return undefined;
      case 'assign':
        this.assign(stmt, scope);
        return undefined;
      case 'block':
        return this.block(stmt.block, scope);
      case 'if':
        if (this.condition(stmt.condition, scope)) return this.block(stmt.then, scope);
        return stmt.otherwise ? this.execute(stmt.otherwise, scope) : undefined;
      case 'while':
        while (this.condition(stmt.condition, scope)) {
          const completion = this.block(stmt.body, scope);
          if (completion === 'break') break;
          if (typeof completion === 'object') return completion;
        }
        return undefined;
      case 'for':
        return this.forLoop(stmt, scope);
      case 'try':
        return this.tryBlock(stmt, scope);
      case 'break':
      case 'continue':
        return stmt.kind;
      case 'return':
        return { returned: stmt.value ? this.evaluate(stmt.value, scope) : null };
    }
  }

  private forLoop(stmt: Extract<Stmt, { kind: 'for' }>, scope: Scope | null): Completion {
    const { iterable, bindings } = stmt;
    let cursor: LoopCursor;
    if (iterable.kind === 'range') {
      const from = this.evaluate(iterable.from, scope);
      const to = this.evaluate(iterable.to, scope);
      this.at(iterable.span);
      cursor = new LoopCursor(null, { from, to });
    } else {
      const source = this.evaluate(iterable.expr, scope);
      this.at(iterable.span);
      cursor = new LoopCursor(source);
    }
    const [first, second] = bindings;
    while (cursor.advance()) {
      const value = second ? cursor.key : cursor.single;
      let inner: Scope = { name: first!.name, value, parent: scope };
      if (second) inner = { name: second.name, value: cursor.item, parent: inner };
      const completion = this.block(stmt.body, inner);
      if (completion === 'break') break;
      if (typeof completion === 'object') return completion;
    }
    return undefined;
  }

  private tryBlock(stmt: Extract<Stmt, { kind: 'try' }>, scope: Scope | null): Completion {
    const { body, binding, handler } = stmt;
    const depth = this.calls.length;
    try {
      return this.block(body, scope);
    } catch (error) {
      if (!(error instanceof Fault)) throw error;
      const { message, span } = runtimeError(error, this.calls);
      this.calls.length = depth;
      if (!binding) return this.block(handler, scope);
      const { line } = this.source.position(span.start);
      const value = errorValue(message, line, error.value);
      return this.block(handler, { name: binding.name, value, parent: scope });
    }
  }

  private assign(stmt: Extract<Stmt, { kind: 'assign' }>, scope: Scope | null): void {
    const { target, op, span } = stmt;
    if (target.kind === 'name') {
      const before = op && this.read(target.name, target.span, scope);
      let value = this.evaluate(stmt.value, scope);
      if (op) {
        this.at(span);
        value = binary(op, before, value);
      }
      this.write(target.name, target.span, value, scope);
      return;
    }
    const object = this.evaluate(target.target, scope);
    const index = this.evaluate(target.index, scope);
    this.at(target.span);
    const before = op && getIndex(object, index);
    let value = this.evaluate(stmt.value, scope);
    if (op) {
      this.at(span);
      value = binary(op, before, value);
    }
    this.at(target.span);
    setIndex(object, index, value);
  }

  // Expressions

  private condition(expr: Expr, scope: Scope | null): boolean {
    const value = this.evaluate(expr, scope);
    this.at(expr.span);
    return truth(value);
  }

  private named(expr: Expr, name: string, scope: Scope | null): Value {
    if (expr.kind === 'fn') return this.closure({ ...expr.fn, name }, scope);
    return this.evaluate(expr, scope);
  }

  private closure(node: FunctionNode, scope: Scope | null): TreeFunction {
    return new TreeFunction(node, scope, this.calls.at(-1)!.isPrelude);
  }

  private evaluate(expr: Expr, scope: Scope | null): Value {
    switch (expr.kind) {
      case 'literal':
        return expr.value;
      case 'name':
        return this.read(expr.name, expr.span, scope);
      case 'template': {
        const parts = expr.parts.map((part) => this.evaluate(part, scope));
        this.at(expr.span);
        return interpolate(parts);
      }
      case 'array':
        return expr.items.map((item) => this.evaluate(item, scope));
      case 'map': {
        const entries = expr.entries.map(({ key, value }) => {
          return [this.evaluate(key, scope), this.evaluate(value, scope)] as const;
        });
        this.at(expr.span);
        const map: OcMap = new Map();
        for (const [key, value] of entries) map.set(mapKey(key), value);
        return map;
      }
      case 'fn':
        return this.closure(expr.fn, scope);
      case 'unary': {
        const operand = this.evaluate(expr.operand, scope);
        this.at(expr.span);
        return expr.op === '-' ? negate(operand) : !truth(operand);
      }
      case 'binary': {
        const left = this.evaluate(expr.left, scope);
        const right = this.evaluate(expr.right, scope);
        this.at(expr.span);
        return binary(expr.op, left, right);
      }
      case 'logical': {
        const left = this.condition(expr.left, scope);
        if (left === (expr.op === 'or')) return left;
        return this.condition(expr.right, scope);
      }
      case 'choice':
        return this.evaluate(
          this.condition(expr.condition, scope) ? expr.then : expr.otherwise,
          scope,
        );
      case 'call': {
        const callee = this.evaluate(expr.callee, scope);
        const args = expr.args.map((arg) => this.evaluate(arg, scope));
        this.at(expr.span);
        return this.call(callee, args);
      }
      case 'index': {
        const target = this.evaluate(expr.target, scope);
        const index = this.evaluate(expr.index, scope);
        this.at(expr.span);
        return getIndex(target, index);
      }
    }
  }

  private call(callee: Value, args: Value[]): Value {
    if (callee instanceof NativeFunction) {
      const problem = arityMessage(callee.name, callee.minArgs, callee.maxArgs, args.length);
      if (problem) throw new Fault(problem);
      return callee.call(args, this.context);
    }
    if (!(callee instanceof TreeFunction)) throw new Fault(`cannot call ${describeValue(callee)}`);

    const { params, body } = callee.node;
    const problem = arityMessage(callee.name, params.length, params.length, args.length);
    if (problem) throw new Fault(problem);
    if (this.calls.length >= this.maxCallDepth) {
      throw new Fault(
        `more than ${this.maxCallDepth} calls inside each other`,
        'a function that calls itself needs a case where it stops',
      );
    }
    let { scope } = callee;
    params.forEach((param, i) => {
      scope = { name: param.name, value: args[i]!, parent: scope };
    });
    this.calls.push({ name: callee.name, isPrelude: callee.isPrelude, span: NOWHERE });
    const completion = this.block(body, scope);
    // Not in a `finally`: after an error, the list of calls is needed for the report.
    this.calls.pop();
    return typeof completion === 'object' ? completion.returned : null;
  }

  // Variables

  private read(name: string, span: Span, scope: Scope | null): Value {
    const found = findScope(name, scope);
    if (found) return found.value;
    this.at(span);
    const globals = this.globalsWith(name);
    if (!globals) return this.builtins.get(name)!;
    const value = globals.get(name);
    if (value === undefined) throw unset(name);
    return value;
  }

  private write(name: string, span: Span, value: Value, scope: Scope | null): void {
    const found = findScope(name, scope);
    if (found) {
      found.value = value;
      return;
    }
    this.at(span);
    const globals = this.globalsWith(name)!;
    if (globals.get(name) === undefined) throw unset(name);
    globals.set(name, value);
  }

  private globalsWith(name: string): Globals | undefined {
    if (!this.calls.at(-1)!.isPrelude && this.user.has(name)) return this.user;
    return this.prelude.has(name) ? this.prelude : undefined;
  }

  private at(span: Span): void {
    this.calls.at(-1)!.span = span;
  }
}

function findScope(name: string, scope: Scope | null): Scope | null {
  let found = scope;
  while (found && found.name !== name) found = found.parent;
  return found;
}

function unset(name: string): Fault {
  return new Fault(`'${name}' is used before it has a value`, `move 'let ${name}' further up`);
}
