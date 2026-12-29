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
import { lex, type Token, type TokenType } from './lexer.ts';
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
};

export interface ParseResult {
  program: Program;
  diagnostics: Diagnostic[];
}

/** Unwinds to the nearest statement after a syntax error, so that parsing can go on. */
class ParseAbort extends Error {}

export function parse(text: string): ParseResult {
  const { tokens, diagnostics } = lex(text);
  const parser = new Parser(tokens, diagnostics);
  const program = parser.program();
  diagnostics.sort((a, b) => a.span.start - b.span.start);
  return { program, diagnostics };
}

class Parser {
  private readonly tokens: Token[];
  private readonly diagnostics: Diagnostic[];
  private index = 0;
  /** Open parentheses and brackets. Line breaks inside them do not end a statement. */
  private grouping = 0;

  constructor(tokens: Token[], diagnostics: Diagnostic[]) {
    this.tokens = tokens;
    this.diagnostics = diagnostics;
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
    const word = previous.type === 'name' ? FOREIGN_WORDS[previous.text] : undefined;
    if (word) this.fail(`'${previous.text}' is not a keyword here`, previous.span, word);
    if (token.type === '=') this.fail('this cannot be assigned to', previous.span);
    this.fail(
      `expected a new line before ${describe(token)}`,
      token.span,
      "put each statement on its own line, or separate them with ';'",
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
        const block = this.block();
        return { kind: 'block', block, span: block.span };
      }
      case 'if':
        return this.ifStatement();
      case 'while': {
        this.index++;
        const condition = this.condition();
        const body = this.block();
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
    const then = this.block();
    let otherwise: Stmt | null = null;
    if (this.accept('else')) {
      if (this.at('if')) otherwise = this.ifStatement();
      else {
        const block = this.block();
        otherwise = { kind: 'block', block, span: block.span };
      }
    }
    return { kind: 'if', condition, then, otherwise, span: this.from(start) };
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
    const body = this.block();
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

  private block(): Block {
    const start = this.expect('{');
    // A function body inside parentheses goes back to one statement per line.
    const grouping = this.grouping;
    this.grouping = 0;
    const body = this.statements('}');
    this.expect('}');
    this.grouping = grouping;
    return { body, span: this.from(start) };
  }

  private binding(what: string): Binding {
    const token = this.peek();
    if (token.type !== 'name') this.fail(`expected ${what} but found ${describe(token)}`);
    this.index++;
    return { name: token.text, span: token.span };
  }

  private functionRest(name: string | null, start: Token): FunctionNode {
    this.expect('(');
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
    return { name, params, body: this.block(), span: this.from(start) };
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
        const args = this.list(')', () => this.expression());
        expr = { kind: 'call', callee: expr, args, span: this.from(first) };
      } else if (token.type === '[' && !this.startsNewStatement(token)) {
        this.index++;
        this.grouping++;
        const index = this.expression();
        this.expect(']');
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
        return { kind: 'map', entries, span: this.from(token) };
      }
    }
    this.index--;
    this.fail(`expected a value but found ${describe(token)}`, span);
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
    const isWord = token.type === 'name' || /^[a-z]+$/.test(token.type);
    if (!isWord || ['number', 'string', 'end'].includes(token.type)) {
      this.fail(`expected a name but found ${describe(token)}`);
    }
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
    this.diagnostics.push({ kind: 'syntax', message, span, hint });
    throw new ParseAbort();
  }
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
