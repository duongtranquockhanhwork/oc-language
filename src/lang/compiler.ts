import type { ArithmeticOperator, BinaryOperator, Block, Expr, FunctionNode, Stmt } from './ast.ts';
import { BUILTINS } from './builtins.ts';
import {
  type CaptureInfo,
  type CompiledProgram,
  type FunctionProto,
  type LocalInfo,
  Op,
} from './bytecode.ts';
import { binary, checkLength } from './operators.ts';
import { parse } from './parser.ts';
import { PRELUDE } from './prelude.ts';
import { CompileError, closestName, type Diagnostic, type Span } from './source.ts';
import type { Value } from './values.ts';

const BINARY_OPS: Record<BinaryOperator, Op> = {
  '+': Op.Add,
  '-': Op.Subtract,
  '*': Op.Multiply,
  '/': Op.Divide,
  '%': Op.Modulo,
  '==': Op.Equal,
  '!=': Op.NotEqual,
  '<': Op.Less,
  '<=': Op.LessEqual,
  '>': Op.Greater,
  '>=': Op.GreaterEqual,
};

/** Names people bring from other languages. */
const FOREIGN_NAMES: Record<string, string> = {
  null: 'nil',
  None: 'nil',
  undefined: 'nil',
  True: 'true',
  False: 'false',
  length: 'len',
  append: 'push',
  println: 'print',
  printf: 'print',
  parseInt: 'num',
  int: 'num',
  float: 'num',
  string: 'str',
};

/**
 * The global variables of one program, or of one REPL session. A global is found by its number at
 * run time; names are only needed while compiling.
 */
export class GlobalTable {
  readonly names: string[] = [];
  private readonly user = new Map<string, number>();
  private readonly prelude = new Map<string, number>();

  declare(name: string, isPrelude: boolean): number {
    const slot = this.names.length;
    this.names.push(name);
    (isPrelude ? this.prelude : this.user).set(name, slot);
    return slot;
  }

  /** User globals hide functions of the standard library with the same name. */
  resolve(name: string): number | undefined {
    return this.user.get(name) ?? this.prelude.get(name);
  }

  isLibrary(name: string): boolean {
    return !this.user.has(name) && this.prelude.has(name);
  }

  /** Returns a function that forgets everything declared after this moment. */
  checkpoint(): () => void {
    const count = this.names.length;
    const before = new Map(this.user);
    return () => {
      this.names.length = count;
      this.user.clear();
      for (const [name, slot] of before) this.user.set(name, slot);
    };
  }

  get userNames(): string[] {
    return [...this.user.keys()];
  }

  visibleNames(): string[] {
    return [...this.user.keys(), ...this.prelude.keys(), ...BUILTINS.map((b) => b.name)];
  }
}

export interface CompileOptions {
  globals?: GlobalTable;
  isPrelude?: boolean;
}

/** Compiles source text, or throws a CompileError listing every problem found. */
export function compile(text: string, options: CompileOptions = {}): CompiledProgram {
  const globals = options.globals ?? new GlobalTable();
  const undo = globals.checkpoint();
  try {
    const { program, diagnostics } = parse(text);
    if (diagnostics.length > 0) throw new CompileError(diagnostics);
    const main: FunctionNode = {
      name: options.isPrelude ? 'standard library' : 'main program',
      params: [],
      body: { body: program, span: { start: 0, end: text.length } },
      span: { start: 0, end: text.length },
    };
    const problems: Diagnostic[] = [];
    const compiler = new FunctionCompiler(null, main, globals, problems, !!options.isPrelude);
    const proto = compiler.compileMain();
    if (problems.length > 0) {
      throw new CompileError(problems.sort((a, b) => a.span.start - b.span.start));
    }
    return { main: proto, globalNames: globals.names };
  } catch (error) {
    undo();
    // The parser and compiler are recursive, so thousands of nested brackets exhaust their stack.
    if (!(error instanceof RangeError)) throw error;
    const span = { start: 0, end: 1 };
    throw new CompileError([{ kind: 'syntax', message: 'the program is nested too deeply', span }]);
  }
}

export function compilePrelude(globals: GlobalTable): CompiledProgram {
  return compile(PRELUDE, { globals, isPrelude: true });
}

interface Local {
  name: string;
  depth: number;
  captured: boolean;
  info: LocalInfo;
}

interface LoopState {
  /** Where `continue` jumps to. */
  start: number;
  /** Locals that exist outside the loop body; the rest are dropped by break and continue. */
  localCount: number;
  /** Try blocks around the loop; those inside it are left by break and continue. */
  tries: number;
  breaks: number[];
}

/** Compiles one function. Nested functions get their own compiler, linked through `parent`. */
class FunctionCompiler {
  private readonly parent: FunctionCompiler | null;
  private readonly node: FunctionNode;
  private readonly globals: GlobalTable;
  private readonly problems: Diagnostic[];
  private readonly isPrelude: boolean;

  private readonly code: number[] = [];
  private readonly spans: Span[] = [];
  private readonly constants: Value[] = [];
  private readonly constantIndex = new Map<Value, number>();
  private readonly protos: FunctionProto[] = [];
  private readonly captures: CaptureInfo[] = [];
  private readonly statements = new Set<number>();
  private readonly localInfos: LocalInfo[] = [];

  private readonly locals: Local[] = [];
  private readonly loops: LoopState[] = [];
  private depth = 0;
  /** Try blocks open at this point of the function. */
  private tries = 0;

  constructor(
    parent: FunctionCompiler | null,
    node: FunctionNode,
    globals: GlobalTable,
    problems: Diagnostic[],
    isPrelude: boolean,
  ) {
    this.parent = parent;
    this.node = node;
    this.globals = globals;
    this.problems = problems;
    this.isPrelude = isPrelude;
  }

  /**
   * Global names are declared before anything is compiled, and global functions get their value
   * first, so functions can call each other regardless of their order.
   */
  compileMain(): FunctionProto {
    const { body } = this.node.body;
    const slots = new Map<Stmt, number>();
    const seen = new Set<string>();
    for (const stmt of body) {
      if (stmt.kind !== 'let' && stmt.kind !== 'fnDecl') continue;
      const { name, span } = stmt.binding;
      if (seen.has(name)) this.problem(`'${name}' is already declared`, span, reuseHint(name));
      seen.add(name);
      slots.set(stmt, this.globals.declare(name, this.isPrelude));
    }
    for (const stmt of body) {
      if (stmt.kind !== 'fnDecl') continue;
      this.function(stmt.fn);
      this.emit(Op.DefineGlobal, stmt.binding.span, slots.get(stmt)!);
    }
    const last = body.at(-1);
    for (const stmt of body) {
      if (stmt.kind === 'fnDecl') continue;
      if (stmt.kind === 'let') {
        this.statements.add(this.code.length);
        this.expression(stmt.value, stmt.binding.name);
        this.emit(Op.DefineGlobal, stmt.span, slots.get(stmt)!);
      } else if (stmt === last && stmt.kind === 'expr') {
        // The value of a program is that of its last expression. The REPL prints it.
        this.statements.add(this.code.length);
        this.expression(stmt.expr);
        this.emit(Op.Return, stmt.span);
      } else this.statement(stmt);
    }
    return this.finish();
  }

  private compileFunction(): FunctionProto {
    for (const param of this.node.params) this.declareLocal(param.name, param.span);
    // Parameters and the body share a scope, so a parameter cannot be redeclared by accident.
    for (const stmt of this.node.body.body) this.statement(stmt);
    return this.finish();
  }

  private finish(): FunctionProto {
    const end = { start: Math.max(0, this.node.span.end - 1), end: this.node.span.end };
    // Every function returns something, but a final `return` or result needs nothing after it.
    const last = this.node.body.body.at(-1)?.kind;
    if (last !== 'return' && (this.parent || last !== 'expr')) {
      this.emit(Op.Nil, end);
      this.emit(Op.Return, end);
    }
    for (const local of this.locals) local.info.to = this.code.length;
    return {
      name: this.node.name,
      arity: this.node.params.length,
      code: Int32Array.from(this.code),
      constants: this.constants,
      protos: this.protos,
      captures: this.captures,
      spans: this.spans,
      statements: this.statements,
      locals: this.localInfos,
      isPrelude: this.isPrelude,
    };
  }

  // Statements

  private statement(stmt: Stmt): void {
    // Compound statements mark their condition or header instead.
    if (!['block', 'while', 'for', 'fnDecl'].includes(stmt.kind)) {
      this.statements.add(this.code.length);
    }
    switch (stmt.kind) {
      case 'let':
        this.expression(stmt.value, stmt.binding.name);
        // Declared after its value is compiled: `let x = x` reads the outer x.
        this.declareLocal(stmt.binding.name, stmt.binding.span);
        return;
      case 'fnDecl':
        // Declared before its body is compiled, so that it can call itself.
        this.declareLocal(stmt.binding.name, stmt.binding.span);
        this.statements.add(this.code.length);
        this.function(stmt.fn);
        return;
      case 'expr':
        if (stmt.expr.kind !== 'call') this.unusedValue(stmt.expr);
        this.expression(stmt.expr);
        this.emit(Op.Pop, stmt.span);
        return;
      case 'assign':
        return this.assignment(stmt);
      case 'block':
        return this.block(stmt.block);
      case 'if':
        return this.ifStatement(stmt);
      case 'while':
        return this.whileStatement(stmt);
      case 'for':
        return this.forStatement(stmt);
      case 'try':
        return this.tryStatement(stmt);
      case 'break':
      case 'continue': {
        const loop = this.loops.at(-1);
        if (!loop) return this.problem(`'${stmt.kind}' outside a loop`, stmt.span);
        this.dropLocals(loop.localCount, stmt.span);
        this.leaveTries(loop.tries, stmt.span);
        if (stmt.kind === 'continue') this.emit(Op.Jump, stmt.span, loop.start);
        else loop.breaks.push(this.emitJump(Op.Jump, stmt.span));
        return;
      }
      case 'return':
        if (!this.parent) return this.problem("'return' outside a function", stmt.span);
        if (stmt.value) this.expression(stmt.value);
        else this.emit(Op.Nil, stmt.span);
        this.leaveTries(0, stmt.span);
        this.emit(Op.Return, stmt.span);
        return;
    }
  }

  /** Only a call can do something besides giving a value. Anything else alone on a line is a slip. */
  private unusedValue({ kind, span, ...expr }: Expr): void {
    let hint = 'print it, store it in a variable, or remove it';
    if (kind === 'binary' && 'op' in expr && expr.op === '==')
      hint = "to change a variable, use '='";
    if (kind === 'unary') hint = 'to go on from the line above, end that line with an operator';
    if (kind === 'name') hint = 'to call a function, add parentheses: name()';
    this.problem('this value is never used', span, hint, 'syntax');
  }

  private block(block: Block): void {
    const localCount = this.locals.length;
    this.depth++;
    for (const stmt of block.body) this.statement(stmt);
    this.endScope(localCount, block.span);
  }

  private endScope(localCount: number, blockSpan: Span): void {
    const end = { start: blockSpan.end - 1, end: blockSpan.end };
    this.dropLocals(localCount, end);
    for (const local of this.locals.splice(localCount)) local.info.to = this.code.length;
    this.depth--;
  }

  /** Emits code that removes locals from the stack. They stay visible to the compiler. */
  private dropLocals(downTo: number, span: Span): void {
    for (let i = this.locals.length - 1; i >= downTo; i--) {
      this.emit(this.locals[i]!.captured ? Op.CloseUpvalue : Op.Pop, span);
    }
  }

  private ifStatement(stmt: Extract<Stmt, { kind: 'if' }>): void {
    this.expression(stmt.condition);
    const skip = this.emitJump(Op.JumpIfFalse, stmt.condition.span);
    this.block(stmt.then);
    if (!stmt.otherwise) return this.patch(skip);
    const end = this.emitJump(Op.Jump, stmt.then.span);
    this.patch(skip);
    this.statement(stmt.otherwise);
    this.patch(end);
  }

  private whileStatement(stmt: Extract<Stmt, { kind: 'while' }>): void {
    const start = this.code.length;
    this.statements.add(start);
    this.expression(stmt.condition);
    const exit = this.emitJump(Op.JumpIfFalse, stmt.condition.span);
    this.loopBody(start, stmt.condition.span, () => this.block(stmt.body), exit);
  }

  private forStatement(stmt: Extract<Stmt, { kind: 'for' }>): void {
    const { iterable, bindings, body, header } = stmt;
    const localCount = this.locals.length;
    this.depth++;
    this.statements.add(this.code.length);
    if (iterable.kind === 'range') {
      this.expression(iterable.from);
      this.expression(iterable.to);
      this.emit(Op.LoopRange, iterable.span);
    } else {
      this.expression(iterable.expr);
      this.emit(Op.Loop, iterable.span);
    }
    // The cursor occupies a stack slot, so it needs a local. No program can use this name.
    this.declareLocal('(loop)', header);

    const start = this.code.length;
    this.statements.add(start);
    const exit = this.emitJump(Op.Next, header, bindings.length);
    const emitBody = () => {
      // The variables are new in every round, so closures made in different rounds do not share them.
      const count = this.locals.length;
      this.depth++;
      for (const binding of bindings) this.declareLocal(binding.name, binding.span);
      for (const inner of body.body) this.statement(inner);
      this.endScope(count, body.span);
    };
    this.loopBody(start, header, emitBody, exit);
    this.endScope(localCount, body.span);
  }

  private loopBody(start: number, span: Span, body: () => void, exit: number): void {
    const { tries } = this;
    const loop: LoopState = { start, localCount: this.locals.length, tries, breaks: [] };
    this.loops.push(loop);
    body();
    this.loops.pop();
    this.emit(Op.Jump, span, start);
    this.patch(exit);
    for (const jump of loop.breaks) this.patch(jump);
  }

  private tryStatement(stmt: Extract<Stmt, { kind: 'try' }>): void {
    const { body, binding, handler, span } = stmt;
    const keyword = { start: span.start, end: span.start + 'try'.length };
    const end = { start: body.span.end - 1, end: body.span.end };
    const toHandler = this.emitJump(Op.Try, keyword);
    this.tries++;
    this.block(body);
    this.tries--;
    this.emit(Op.EndTry, end);
    const toEnd = this.emitJump(Op.Jump, end);

    // The machine gets here with the stack as it was at `Op.Try`, plus the error.
    this.patch(toHandler);
    const localCount = this.locals.length;
    this.depth++;
    this.declareLocal(binding?.name ?? '(error)', binding?.span ?? handler.span);
    for (const inner of handler.body) this.statement(inner);
    this.endScope(localCount, handler.span);
    this.patch(toEnd);
  }

  /** Before jumping out of try blocks, the machine has to forget their handlers. */
  private leaveTries(downTo: number, span: Span): void {
    for (let i = this.tries; i > downTo; i--) this.emit(Op.EndTry, span);
  }

  private assignment(stmt: Extract<Stmt, { kind: 'assign' }>): void {
    const { target, op, value, span } = stmt;
    if (target.kind === 'name') {
      if (op) this.variable(target.name, target.span, 'get');
      this.expression(value);
      if (op) this.emit(BINARY_OPS[op as ArithmeticOperator], span);
      this.variable(target.name, target.span, 'set');
      return;
    }
    this.expression(target.target);
    this.expression(target.index);
    if (op) {
      // The target and index are evaluated once, even in `list[next()] += 1`.
      this.emit(Op.Dup2, target.span);
      this.emit(Op.GetIndex, target.span);
    }
    this.expression(value);
    if (op) this.emit(BINARY_OPS[op], span);
    this.emit(Op.SetIndex, target.span);
  }

  // Expressions

  /** `name` is given to a function literal, so that `let double = fn(x) ...` shows as "double". */
  private expression(expr: Expr, name?: string): void {
    const constant = fold(expr);
    if (constant !== undefined) return this.constant(constant, expr.span);
    switch (expr.kind) {
      case 'literal':
        return this.constant(expr.value, expr.span);
      case 'name':
        return this.variable(expr.name, expr.span, 'get');
      case 'template':
        for (const part of expr.parts) this.expression(part);
        return this.emit(Op.Interpolate, expr.span, expr.parts.length);
      case 'array':
        for (const item of expr.items) this.expression(item);
        return this.emit(Op.Array, expr.span, expr.items.length);
      case 'map':
        for (const { key, value } of expr.entries) {
          this.expression(key);
          this.expression(value);
        }
        return this.emit(Op.Map, expr.span, expr.entries.length);
      case 'fn':
        return this.function(name === undefined ? expr.fn : { ...expr.fn, name });
      case 'unary':
        this.expression(expr.operand);
        return this.emit(expr.op === '-' ? Op.Negate : Op.Not, expr.span);
      case 'binary':
        this.expression(expr.left);
        this.expression(expr.right);
        return this.emit(BINARY_OPS[expr.op], expr.span);
      case 'logical': {
        this.expression(expr.left);
        const end = this.emitJump(expr.op === 'and' ? Op.AndJump : Op.OrJump, expr.left.span);
        this.expression(expr.right);
        this.emit(Op.CheckBool, expr.right.span);
        return this.patch(end);
      }
      case 'choice': {
        this.expression(expr.condition);
        const skip = this.emitJump(Op.JumpIfFalse, expr.condition.span);
        this.expression(expr.then);
        const end = this.emitJump(Op.Jump, expr.then.span);
        this.patch(skip);
        this.expression(expr.otherwise);
        return this.patch(end);
      }
      case 'call':
        this.expression(expr.callee);
        for (const arg of expr.args) this.expression(arg);
        return this.emit(Op.Call, expr.span, expr.args.length);
      case 'index':
        this.expression(expr.target);
        this.expression(expr.index);
        return this.emit(Op.GetIndex, expr.span);
    }
  }

  private function(node: FunctionNode): void {
    const compiler = new FunctionCompiler(this, node, this.globals, this.problems, this.isPrelude);
    this.protos.push(compiler.compileFunction());
    this.emit(Op.Closure, node.span, this.protos.length - 1);
  }

  private constant(value: number | string | boolean | null, span: Span): void {
    if (value === null) return this.emit(Op.Nil, span);
    if (typeof value === 'boolean') return this.emit(value ? Op.True : Op.False, span);
    let index = this.constantIndex.get(value);
    // Map treats 0 and -0 as one key, but 1/-0 must not turn into 1/0.
    if (index === undefined || Object.is(value, -0)) {
      index = this.constants.push(value) - 1;
      if (!Object.is(value, -0)) this.constantIndex.set(value, index);
    }
    this.emit(Op.Const, span, index);
  }

  // Variables

  private variable(name: string, span: Span, action: 'get' | 'set'): void {
    const get = action === 'get';
    const local = this.resolveLocal(name);
    if (local >= 0) return this.emit(get ? Op.GetLocal : Op.SetLocal, span, local);
    const upvalue = this.resolveUpvalue(name);
    if (upvalue >= 0) return this.emit(get ? Op.GetUpvalue : Op.SetUpvalue, span, upvalue);
    const global = this.globals.resolve(name);
    const builtin = BUILTINS.findIndex((b) => b.name === name);
    if (global === undefined && builtin < 0) return this.unknownName(name, span);
    if (!get && (global === undefined || this.globals.isLibrary(name))) {
      return this.problem(
        `'${name}' is built in and cannot be changed`,
        span,
        `declare your own with: let ${name} = ...`,
      );
    }
    if (global === undefined) this.emit(Op.GetBuiltin, span, builtin);
    else this.emit(get ? Op.GetGlobal : Op.SetGlobal, span, global);
  }

  private resolveLocal(name: string): number {
    return this.locals.findLastIndex((local) => local.name === name);
  }

  /** Finds `name` in an enclosing function and passes it down through every function between. */
  private resolveUpvalue(name: string): number {
    if (!this.parent) return -1;
    const local = this.parent.resolveLocal(name);
    if (local >= 0) {
      this.parent.locals[local]!.captured = true;
      return this.capture(name, true, local);
    }
    const outer = this.parent.resolveUpvalue(name);
    return outer < 0 ? -1 : this.capture(name, false, outer);
  }

  private capture(name: string, fromLocal: boolean, index: number): number {
    const known = this.captures.findIndex((c) => c.fromLocal === fromLocal && c.index === index);
    return known >= 0 ? known : this.captures.push({ name, fromLocal, index }) - 1;
  }

  private declareLocal(name: string, span: Span): void {
    const clash = this.locals.some((l) => l.name === name && l.depth === this.depth);
    if (clash) this.problem(`'${name}' is already declared in this block`, span, reuseHint(name));
    const info = { name, slot: this.locals.length, from: this.code.length, to: 0 };
    this.localInfos.push(info);
    this.locals.push({ name, depth: this.depth, captured: false, info });
  }

  private unknownName(name: string, span: Span): void {
    const known = this.globals.visibleNames();
    for (let fn: FunctionCompiler | null = this; fn; fn = fn.parent) {
      if (fn.parent && fn.node.name === name) {
        // `let f = fn() => f()` inside a block: f only exists once the whole line is done.
        const hint = `write fn ${name}(...) { ... }, which can call itself`;
        return this.problem(`'${name}' does not exist yet at this point`, span, hint);
      }
      known.push(...fn.locals.map((l) => l.name).filter((n) => !n.startsWith('(')));
    }
    const foreign = Object.hasOwn(FOREIGN_NAMES, name) ? FOREIGN_NAMES[name] : undefined;
    const guess = foreign ?? closestName(name, known);
    this.problem(
      `'${name}' is not defined`,
      span,
      guess ? `did you mean '${guess}'?` : `declare it first with: let ${name} = ...`,
    );
  }

  // Output

  private emit(op: Op, span: Span, ...operands: number[]): void {
    this.code.push(op, ...operands);
    for (let i = 0; i <= operands.length; i++) this.spans.push(span);
  }

  /** Emits a jump whose target is filled in later by `patch`. Returns where to fill it in. */
  private emitJump(op: Op, span: Span, ...operands: number[]): number {
    const hole = this.code.length + 1;
    this.emit(op, span, -1, ...operands);
    return hole;
  }

  private patch(hole: number): void {
    this.code[hole] = this.code.length;
  }

  private problem(message: string, span: Span, hint?: string, kind: 'name' | 'syntax' = 'name') {
    this.problems.push({ kind, message, span, hint });
  }
}

function reuseHint(name: string): string {
  return `to change its value, write: ${name} = ...`;
}

type Constant = number | string | boolean | null;

/**
 * Computes an expression made only of literals. Returns undefined when it cannot, which includes
 * expressions that fail: `1 / 0` has to fail when it runs, not when it is compiled.
 */
function fold(expr: Expr): Constant | undefined {
  if (expr.kind === 'literal') return expr.value;
  if (expr.kind === 'unary') {
    const operand = fold(expr.operand);
    if (expr.op === '-' && typeof operand === 'number') return -operand;
    if (expr.op === 'not' && typeof operand === 'boolean') return !operand;
    return undefined;
  }
  if (expr.kind !== 'binary') return undefined;
  const left = fold(expr.left);
  if (left === undefined) return undefined;
  const right = fold(expr.right);
  if (right === undefined) return undefined;
  try {
    const value = binary(expr.op, left, right);
    return typeof value === 'string' ? checkLength(value) : (value as Constant);
  } catch {
    return undefined;
  }
}
