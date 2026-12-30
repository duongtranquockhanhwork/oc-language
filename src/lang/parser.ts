import type {
  ArithmeticOperator,
  BinaryOperator,
  Binding,
  Block,
  Expr,
  FunctionNode,
  Iterable,
  Program,
  Stmt,
} from './ast.ts';
import { KEYWORDS, lex, type Token, type TokenType } from './lexer.ts';
import type { Diagnostic, Span } from './source.ts';

/** How tightly each binary operator binds. Higher binds tighter. */
const PRECEDENCE: Partial<Record<TokenType, number>> = {
  or: 1,
  and: 2,
  '==': 4,
  '!=': 4,
  '<': 5,
  '<=': 5,
  '>': 5,
  '>=': 5,
  '+': 6,
  '-': 6,
  '*': 7,
  '/': 7,
  '%': 7,
};
const NOT_PRECEDENCE = 3;
const COMPARISONS = new Set<TokenType>(['==', '!=', '<', '<=', '>', '>=']);
const ASSIGNMENTS = new Set<TokenType>(['=', '+=', '-=', '*=', '/=', '%=']);
const STATEMENT_STARTS = new Set<TokenType>([
  'let',
  'fn',
  'if',
  'while',
  'for',
  'try',
  'break',
  'continue',
  'return',
]);

/** Words other languages start a statement with. */
const FOREIGN_WORDS: Record<string, string> = {
  var: "use 'let' to make a variable",
  const: "use 'let' to make a variable",
  function: "use 'fn' to make a function",
  func: "use 'fn' to make a function",
  def: "use 'fn' to make a function",
  elif: "use 'else if'",
  foreach: "use 'for item in list { ... }'",
  throw: 'use fail(message)',
  raise: 'use fail(message)',
  import: 'a program is a single file: there are no modules',
  class: 'there are no classes: a map can hold values and functions',
};

export interface ParseResult {
  program: Program;
  layout: Layout;
  diagnostics: Diagnostic[];
}

/** What the syntax tree leaves out and the formatter needs. */
export interface Layout {
  tokens: Token[];
  comments: Span[];
  /** Tokens that start a statement. */
  statements: Set<Token>;
  /** `(` and `[` that belong to what is in front of them: `f(x)`, `list[0]`. */
  attached: Set<Token>;
  /** The `-` of `-x`. */
  negations: Set<Token>;
  /** Both braces of `{a: 1}`. All other braces are around code. */
  maps: Set<Token>;
  /** From the `{` of a body, an `else` or a `catch` to the `if`, `fn`, `try`... it belongs to. */
  owners: Map<Token, Token>;
}

/** Unwinds to the nearest statement after a syntax error, so that parsing can go on. */
class ParseAbort extends Error {}

export function parse(text: string): ParseResult {
  const { tokens, comments, diagnostics, brokenFrom } = lex(text);
  const parser = new Parser(text, tokens, diagnostics, brokenFrom);
  const program = parser.program();
  const layout = { tokens, comments, ...parser.roles };
  return { program, layout, diagnostics: firstPerLine(text, diagnostics) };
}

/** A second error on the same line is nearly always a consequence of the first. */
function firstPerLine(text: string, diagnostics: Diagnostic[]): Diagnostic[] {
  let lineEnd = -1;
  return diagnostics
    .sort((a, b) => a.span.start - b.span.start)
    .filter(({ span }) => {
      if (span.start <= lineEnd) return false;
      const newline = text.indexOf('\n', span.start);
      lineEnd = newline < 0 ? text.length : newline;
      return true;
    });
}

class Parser {
  readonly roles: Omit<Layout, 'tokens' | 'comments'> = {
    statements: new Set(),
    attached: new Set(),
    negations: new Set(),
    maps: new Set(),
    owners: new Map(),
  };
  private readonly text: string;
  private readonly tokens: Token[];
  private readonly diagnostics: Diagnostic[];
  private readonly brokenFrom: number;
  private index = 0;
  /** Open parentheses and brackets. Line breaks inside them do not end a statement. */
  private grouping = 0;
  /** A block that looks closed too late or too early, going by its indentation. */
  private oddBlock: Token | null = null;

  constructor(text: string, tokens: Token[], diagnostics: Diagnostic[], brokenFrom: number) {
    this.text = text;
    this.tokens = tokens;
    this.diagnostics = diagnostics;
    this.brokenFrom = brokenFrom;
  }

  program(): Program {
    return this.statements('end');
  }

  // Statements

  private statements(until: 'end' | '}'): Stmt[] {
    const list: Stmt[] = [];
    for (;;) {
      while (this.accept(';'));
      if (this.at(until) || this.at('end')) return list;
      const before = this.index;
      this.roles.statements.add(this.peek());
      try {
        list.push(this.statement());
        this.endOfStatement();
      } catch (error) {
        if (!(error instanceof ParseAbort)) throw error;
        this.grouping = 0;
        this.recover(before);
      }
    }
  }

  private endOfStatement(): void {
    const token = this.peek();
    if (token.newlineBefore || token.type === ';' || token.type === '}' || token.type === 'end') {
      return;
    }
    const previous = this.tokens[this.index - 1]!;
    const isWord = previous.type === 'name';
    const advice = isWord && Object.hasOwn(FOREIGN_WORDS, previous.text);
    if (advice) {
      const hint = FOREIGN_WORDS[previous.text];
      this.fail(`'${previous.text}' is not a keyword here`, previous.span, hint);
    }
    if (token.type === '=') this.fail('this cannot be assigned to', previous.span);
    const looksLikeCall =
      isWord && ['name', 'number', 'string', 'templateStart'].includes(token.type);
    this.fail(
      `expected a new line before ${describe(token)}`,
      token.span,
      looksLikeCall
        ? `to call a function, use parentheses: ${previous.text}(...)`
        : "put each statement on its own line, or separate them with ';'",
    );
  }

  /** Skips to where the next statement probably starts. A block on the way is skipped whole. */
  private recover(before: number): void {
    if (this.index === before) this.index++;
    let open = 0;
    while (!this.at('end')) {
      const token = this.peek();
      if (open === 0) {
        if (token.type === '}' || token.type === ';') return;
        if (token.newlineBefore || STATEMENT_STARTS.has(token.type)) return;
      }
      if (token.type === '{') open++;
      if (token.type === '}') open--;
      this.index++;
    }
  }

  private statement(): Stmt {
    const token = this.peek();
    switch (token.type) {
      case 'let': {
        this.index++;
        const binding = this.binding('a variable name');
        this.expect('=', `give '${binding.name}' a starting value, for example: = nil`);
        const value = this.expression();
        return { kind: 'let', binding, value, span: this.from(token) };
      }
      case 'fn': {
        // `fn name(...)` declares; `fn(...)` is an expression.
        if (this.tokens[this.index + 1]?.type !== 'name') break;
        this.index++;
        const binding = this.binding('a function name');
        const fn = this.functionRest(binding.name, token);
        return { kind: 'fnDecl', binding, fn, span: fn.span };
      }
      case '{': {
        if (this.startsMap()) break;
        const block = this.block();
        return { kind: 'block', block, span: block.span };
      }
      case '}':
        this.fail("this '}' has no matching '{'");
        break;
      case 'if':
        return this.ifStatement();
      case 'try':
        return this.tryStatement();
      case 'while': {
        this.index++;
        const condition = this.condition();
        const body = this.block(token);
        return { kind: 'while', condition, body, span: this.from(token) };
      }
      case 'for':
        return this.forStatement();
      case 'break':
      case 'continue':
        this.index++;
        return { kind: token.type, span: token.span };
      case 'return': {
        this.index++;
        const next = this.peek();
        const bare =
          next.newlineBefore || next.type === '}' || next.type === ';' || next.type === 'end';
        const value = bare ? null : this.expression();
        return { kind: 'return', value, span: this.from(token) };
      }
    }
    return this.expressionStatement();
  }

  /** `{ name: value }` at the start of a statement is a map. No statement begins with `name:`. */
  private startsMap(): boolean {
    const [key, colon] = this.tokens.slice(this.index + 1, this.index + 3);
    if (colon?.type !== ':') return false;
    return key!.type === 'string' || key!.type === 'number' || isWord(key!);
  }

  private expressionStatement(): Stmt {
    const first = this.peek();
    const expr = this.expression();
    const token = this.peek();
    if (!ASSIGNMENTS.has(token.type)) return { kind: 'expr', expr, span: expr.span };
    if (expr.kind !== 'name' && expr.kind !== 'index') {
      this.fail('this cannot be assigned to', expr.span, 'only a variable, a[i] or m.key can');
    }
    this.index++;
    const value = this.expression();
    const op = token.type === '=' ? null : (token.type[0] as ArithmeticOperator);
    return { kind: 'assign', target: expr, op, value, span: this.from(first) };
  }

  private ifStatement(): Stmt {
    const start = this.advance();
    const condition = this.condition();
    const then = this.block(start);
    let otherwise: Stmt | null = null;
    if (this.at('else')) {
      this.roles.owners.set(this.advance(), start);
      if (this.at('if')) otherwise = this.ifStatement();
      else {
        const block = this.block(start);
        otherwise = { kind: 'block', block, span: block.span };
      }
    }
    return { kind: 'if', condition, then, otherwise, span: this.from(start) };
  }

  private tryStatement(): Stmt {
    const start = this.advance();
    const body = this.block(start);
    const middle = this.expect('catch', 'write: try { ... } catch error { ... }');
    this.roles.owners.set(middle, start);
    if (this.at('(')) {
      this.fail("expected '{' but found '('", undefined, 'write: catch error { ... }');
    }
    const binding = this.at('name') ? this.binding('a variable name') : null;
    const handler = this.block(start);
    return { kind: 'try', body, binding, handler, span: this.from(start) };
  }

  private forStatement(): Stmt {
    const start = this.advance();
    const bindings = [this.binding('a variable name')];
    if (this.accept(',')) bindings.push(this.binding('a second variable name'));
    this.expect('in', 'loops look like: for item in list { ... }');
    const from = this.expression();
    let iterable: Iterable = { kind: 'value', expr: from, span: from.span };
    if (this.accept('..')) {
      const to = this.expression();
      iterable = { kind: 'range', from, to, span: join(from.span, to.span) };
    }
    const header = this.from(start);
    const body = this.block(start);
    return { kind: 'for', bindings, iterable, body, header, span: this.from(start) };
  }

  private condition(): Expr {
    // `{` may begin a map, but an empty one here means that the condition was forgotten.
    if (this.at('{') && this.tokens[this.index + 1]!.type === '}') {
      this.fail("expected a condition but found '{'");
    }
    const condition = this.expression();
    if (this.at('='))
      this.fail("expected '{' but found '='", this.peek().span, "compare with '=='");
    return condition;
  }

  /** `owner` is the token that the statement or function around the block starts with. */
  private block(owner?: Token): Block {
    const start = this.expect('{', 'the body goes in braces: { ... }');
    if (owner) this.roles.owners.set(start, owner);
    // A function body inside parentheses goes back to one statement per line.
    const grouping = this.grouping;
    this.grouping = 0;
    const body = this.statements('}');
    this.closeBlock(start);
    this.grouping = grouping;
    return { body, span: this.from(start) };
  }

  /**
   * When a brace is missing, the end of the program is the last place to look for it. Blocks usually
   * close at the indentation of the line that opened them, and the first that does not is the suspect.
   */
  private closeBlock(start: Token): void {
    if (this.at('end')) {
      const { span } = this.oddBlock ?? start;
      this.fail("this '{' is never closed", span, "add a '}' where the block ends");
    }
    const end = this.advance();
    if (end.newlineBefore && this.indentOf(end) !== this.indentOf(start)) this.oddBlock ??= start;
  }

  private indentOf({ span }: Token): number {
    const lineStart = this.text.lastIndexOf('\n', span.start - 1) + 1;
    return this.text.slice(lineStart).search(/\S/);
  }

  private binding(what: string): Binding {
    const token = this.peek();
    if (token.type !== 'name') this.fail(`expected ${what} but found ${describe(token)}`);
    this.index++;
    return { name: token.text, span: token.span };
  }

  private functionRest(name: string | null, start: Token): FunctionNode {
    this.roles.attached.add(this.expect('('));
    const params = this.list(')', () => this.binding('a parameter name'));
    const arrow = this.peek();
    if (this.accept('=>')) {
      const value = this.expression();
      const returned: Stmt = { kind: 'return', value, span: value.span };
      return { name, params, body: { body: [returned], span: value.span }, span: this.from(start) };
    }
    if (arrow.type !== '{') {
      this.fail(`expected '{' or '=>' but found ${describe(arrow)}`);
    }
    return { name, params, body: this.block(start), span: this.from(start) };
  }

  // Expressions

  /** Precedence climbing: parses operators that bind at least as tightly as `minimum`. */
  private expression(minimum = 1): Expr {
    const first = this.peek();
    let left = this.unary();
    for (;;) {
      const token = this.peek();
      const precedence = PRECEDENCE[token.type];
      if (precedence === undefined || precedence < minimum) return left;
      if (token.type === '-' && this.startsNewStatement(token)) return left;
      this.index++;
      const right = this.expression(precedence + 1);
      const span = this.from(first);
      if (token.type === 'and' || token.type === 'or') {
        left = { kind: 'logical', op: token.type, left, right, span };
      } else {
        left = { kind: 'binary', op: token.type as BinaryOperator, left, right, span };
        const next = this.peek();
        if (COMPARISONS.has(token.type) && COMPARISONS.has(next.type)) {
          this.fail(
            'comparisons cannot be chained',
            next.span,
            "write it as two comparisons joined with 'and'",
          );
        }
      }
    }
  }

  private unary(): Expr {
    const token = this.peek();
    if (token.type === 'not') {
      this.index++;
      const operand = this.expression(NOT_PRECEDENCE);
      return { kind: 'unary', op: 'not', operand, span: this.from(token) };
    }
    if (token.type === '-') {
      this.index++;
      this.roles.negations.add(token);
      const operand = this.unary();
      return { kind: 'unary', op: '-', operand, span: this.from(token) };
    }
    return this.postfix();
  }

  private postfix(): Expr {
    const first = this.peek();
    let expr = this.primary();
    for (;;) {
      const token = this.peek();
      if (token.type === '.') {
        this.index++;
        const key = this.fieldName();
        expr = { kind: 'index', target: expr, index: key, span: this.from(first) };
      } else if (token.type === '(' && !this.startsNewStatement(token)) {
        this.index++;
        this.roles.attached.add(token);
        const args = this.list(')', () => this.expression());
        expr = { kind: 'call', callee: expr, args, span: this.from(first) };
      } else if (token.type === '[' && !this.startsNewStatement(token)) {
        this.index++;
        this.roles.attached.add(token);
        this.grouping++;
        const index = this.expression();
        this.expect(']', this.at(':') ? 'to take a part, use slice(list, from, to)' : undefined);
        this.grouping--;
        expr = { kind: 'index', target: expr, index, span: this.from(first) };
      } else return expr;
    }
  }

  /**
   * `(`, `[` and `-` can either continue an expression or begin a statement. At the start of a line
   * they begin a statement, unless we are inside parentheses.
   */
  private startsNewStatement(token: Token): boolean {
    return token.newlineBefore && this.grouping === 0;
  }

  private primary(): Expr {
    const token = this.advance();
    const { span } = token;
    switch (token.type) {
      case 'number':
        return { kind: 'literal', value: token.number, span };
      case 'string':
        return { kind: 'literal', value: token.text, span };
      case 'true':
      case 'false':
        return { kind: 'literal', value: token.type === 'true', span };
      case 'nil':
        return { kind: 'literal', value: null, span };
      case 'name':
        return { kind: 'name', name: token.text, span };
      case 'templateStart':
        return this.template(token);
      case 'if':
        return this.choice(token);
      case 'fn': {
        const fn = this.functionRest(null, token);
        return { kind: 'fn', fn, span: fn.span };
      }
      case '(': {
        this.grouping++;
        const expr = this.expression();
        this.expect(')');
        this.grouping--;
        return expr;
      }
      case '[': {
        const items = this.list(']', () => this.expression());
        return { kind: 'array', items, span: this.from(token) };
      }
      case '{': {
        const entries = this.list('}', () => this.mapEntry());
        this.roles.maps.add(token).add(this.tokens[this.index - 1]!);
        return { kind: 'map', entries, span: this.from(token) };
      }
    }
    const isDecimal = token.type === '.' && this.at('number');
    if (token.type !== 'end') this.index--;
    const hint = isDecimal ? 'write a digit before the dot: 0.5' : undefined;
    this.fail(`expected a value but found ${describe(token)}`, span, hint);
  }

  /** `if test { a } else { b }` where a value is expected. Each branch is a single expression. */
  private choice(start: Token): Expr {
    const condition = this.condition();
    const then = this.branch(start);
    const middle = this.expect('else', "an 'if' that gives a value needs an 'else' too");
    this.roles.owners.set(middle, start);
    const otherwise = this.at('if') ? this.choice(this.advance()) : this.branch(start);
    return { kind: 'choice', condition, then, otherwise, span: this.from(start) };
  }

  private branch(owner: Token): Expr {
    this.roles.owners.set(this.expect('{', 'each value goes in braces: { ... }'), owner);
    this.grouping++;
    const value = this.expression();
    this.expect('}', "an 'if' that gives a value has one value in each branch");
    this.grouping--;
    return value;
  }

  private template(start: Token): Expr {
    const parts: Expr[] = [];
    const text = (token: Token) => {
      if (token.text) parts.push({ kind: 'literal', value: token.text, span: token.span });
    };
    text(start);
    this.grouping++;
    for (;;) {
      parts.push(this.expression());
      const token = this.peek();
      if (token.type !== 'templateMiddle' && token.type !== 'templateEnd') {
        this.fail(`expected '}' but found ${describe(token)}`);
      }
      this.index++;
      text(token);
      if (token.type === 'templateEnd') break;
    }
    this.grouping--;
    return { kind: 'template', parts, span: this.from(start) };
  }

  private mapEntry(): { key: Expr; value: Expr } {
    const token = this.peek();
    let key: Expr;
    if (token.type === '[') {
      this.index++;
      key = this.expression();
      this.expect(']');
    } else if (token.type === 'string' || token.type === 'number') key = this.primary();
    else key = this.fieldName();
    this.expect(':', 'map entries look like: { name: value }');
    return { key, value: this.expression() };
  }

  /** A name after a dot or before a colon. Keywords are fine here: `token.in`. */
  private fieldName(): Expr {
    const token = this.peek();
    if (!isWord(token)) this.fail(`expected a name but found ${describe(token)}`);
    this.index++;
    return { kind: 'literal', value: token.text || token.type, span: token.span };
  }

  /** Comma-separated items up to `close`. A trailing comma is allowed. */
  private list<T>(close: ')' | ']' | '}', item: () => T): T[] {
    this.grouping++;
    const items: T[] = [];
    while (!this.at(close)) {
      items.push(item());
      if (!this.accept(',')) break;
    }
    if (!this.at(close)) {
      this.fail(`expected ',' or '${close}' but found ${describe(this.peek())}`);
    }
    this.index++;
    this.grouping--;
    return items;
  }

  // Token helpers

  private peek(): Token {
    return this.tokens[this.index]!;
  }

  private advance(): Token {
    const token = this.peek();
    if (token.type !== 'end') this.index++;
    return token;
  }

  private at(type: TokenType): boolean {
    return this.peek().type === type;
  }

  private accept(type: TokenType): boolean {
    if (!this.at(type)) return false;
    this.index++;
    return true;
  }

  private expect(type: TokenType, hint?: string): Token {
    if (this.at(type)) return this.tokens[this.index++]!;
    this.fail(`expected '${type}' but found ${describe(this.peek())}`, this.peek().span, hint);
  }

  /** From the start of `token` to the end of the last token read. */
  private from(token: Token): Span {
    return join(token.span, this.tokens[this.index - 1]!.span);
  }

  private fail(message: string, span: Span = this.peek().span, hint?: string): never {
    // The lexer has reported these already.
    const known = this.tokens[this.index - 1]?.broken || this.peek().span.start > this.brokenFrom;
    if (!known) {
      this.diagnostics.push({ kind: 'syntax', message, span, hint, unfinished: this.at('end') });
    }
    throw new ParseAbort();
  }
}

/** A name or a keyword. After a dot or before a colon, both are just words. */
function isWord(token: Token): boolean {
  return token.type === 'name' || (KEYWORDS as readonly string[]).includes(token.type);
}

function join(a: Span, b: Span): Span {
  return { start: a.start, end: b.end };
}

function describe(token: Token): string {
  switch (token.type) {
    case 'end':
      return 'the end of the program';
    case 'name':
      return `'${token.text}'`;
    case 'number':
      return `the number ${token.number}`;
    case 'string':
    case 'templateStart':
      return 'a string';
    case 'templateMiddle':
    case 'templateEnd':
      return "the '}' that ends a ${...}";
    default:
      return `'${token.type}'`;
  }
}
