import type { Diagnostic, Span } from './source.ts';

export const KEYWORDS = [
  'let',
  'fn',
  'if',
  'else',
  'while',
  'for',
  'in',
  'break',
  'continue',
  'return',
  'try',
  'catch',
  'and',
  'or',
  'not',
  'true',
  'false',
  'nil',
] as const;

const SYMBOLS = [
  '+=',
  '-=',
  '*=',
  '/=',
  '%=',
  '==',
  '!=',
  '<=',
  '>=',
  '=>',
  '..',
  '+',
  '-',
  '*',
  '/',
  '%',
  '=',
  '<',
  '>',
  '(',
  ')',
  '[',
  ']',
  '{',
  '}',
  ',',
  ':',
  ';',
  '.',
] as const;

/**
 * Spellings from other languages: what to write instead, and the token to go on with. Reading `&&` as
 * `and` lets the parser continue as if nothing had happened, so one mistake is reported once.
 */
const FOREIGN_SYMBOLS: Record<string, { advice: string; as?: Sym | Keyword }> = {
  '===': { advice: "use '=='", as: '==' },
  '!==': { advice: "use '!='", as: '!=' },
  '...': { advice: "use '..'", as: '..' },
  '&&': { advice: "use 'and'", as: 'and' },
  '||': { advice: "use 'or'", as: 'or' },
  '++': { advice: "use '+= 1'" },
  '--': { advice: "use '-= 1'" },
  '**': { advice: 'use pow(x, y)', as: '*' },
  ':=': { advice: "use '='", as: '=' },
  '->': { advice: "use '=>'", as: '=>' },
  '!': { advice: "use 'not'", as: 'not' },
  '?': { advice: 'to choose between two values, write: if test { a } else { b }' },
};

export type Keyword = (typeof KEYWORDS)[number];
export type Sym = (typeof SYMBOLS)[number];

/**
 * `"a ${x} b ${y} c"` becomes: templateStart "a ", tokens of x, templateMiddle " b ", tokens of y,
 * templateEnd " c". The parser never has to look inside a string.
 */
export type TokenType =
  | Keyword
  | Sym
  | 'name'
  | 'number'
  | 'string'
  | 'templateStart'
  | 'templateMiddle'
  | 'templateEnd'
  | 'end';

export interface Token {
  type: TokenType;
  span: Span;
  /** Identifier name or decoded string text. */
  text: string;
  /** Value of a number token. */
  number: number;
  /** Whether a line break separates this token from the previous one. */
  newlineBefore: boolean;
  /** A string that never ends. What follows it cannot be trusted, so the parser stays quiet there. */
  broken: boolean;
}

/** An open `${`. */
interface Template {
  /** Where the string around it starts. */
  stringStart: number;
  /** Where the `${` itself is. */
  start: number;
  /** How many braces are open inside it. */
  braces: number;
}

const NAME_START = /[\p{L}_]/u;
const NAME_PART = /[\p{L}\p{M}\p{N}_]/u;
const DIGIT = /[0-9]/;
// `0..10` is a range, so a dot only belongs to the number when a digit follows.
const NUMBER = /[0-9][0-9_]*(\.[0-9][0-9_]*)?([eE][+-]?[0-9]+)?/y;
/** Single quotes, and the curly ones that word processors make. */
const FOREIGN_QUOTES = /['‘’][^'‘’\n]*['‘’]?|[“”„][^“”\n]*[“”]?/y;
const ESCAPES: Record<string, string> = {
  n: '\n',
  t: '\t',
  r: '\r',
  '"': '"',
  '\\': '\\',
  $: '$',
};
const KEYWORD_SET: ReadonlySet<string> = new Set(KEYWORDS);

export interface LexResult {
  tokens: Token[];
  /** Where the comments are, for the formatter. */
  comments: Span[];
  diagnostics: Diagnostic[];
  /** Set when a `${` is never closed: from here on, code and text have changed places. */
  brokenFrom: number;
}

export function lex(text: string): LexResult {
  return new Lexer(text).run();
}

class Lexer {
  private readonly text: string;
  private readonly tokens: Token[] = [];
  private readonly comments: Span[] = [];
  private readonly diagnostics: Diagnostic[] = [];
  private pos = 0;
  private newline = false;
  private brokenFrom = Infinity;
  private readonly templates: Template[] = [];

  constructor(text: string) {
    this.text = text;
  }

  run(): LexResult {
    for (;;) {
      this.skipBlanks();
      if (this.pos >= this.text.length) break;
      this.next();
    }
    if (this.templates[0]) {
      this.templateNeverClosed(this.templates[0]);
      this.diagnostics.at(-1)!.unfinished = true;
    }
    this.push('end', this.pos);
    const { tokens, comments, diagnostics, brokenFrom } = this;
    return { tokens, comments, diagnostics, brokenFrom };
  }

  private next(): void {
    const start = this.pos;
    const char = this.charAt(start);

    if (NAME_START.test(char)) return this.name();
    if (DIGIT.test(char)) return this.number();
    if (char === '"') {
      this.pos++;
      return this.string(start, start);
    }

    const template = this.templates.at(-1);
    if (template && char === '{') template.braces++;
    if (template && char === '}') {
      if (template.braces === 0) {
        this.templates.pop();
        this.pos++;
        return this.string(start, template.stringStart, template);
      }
      template.braces--;
    }

    for (const length of [3, 2, 1]) {
      const symbol = this.text.slice(start, start + length);
      if (symbol.length < length) continue;
      if (Object.hasOwn(FOREIGN_SYMBOLS, symbol)) {
        // `a--b` and `a**b` are caught here too: neither means anything in this language.
        const { advice, as } = FOREIGN_SYMBOLS[symbol]!;
        this.pos += length;
        this.error(`'${symbol}' is not an operator here`, start, advice);
        if (as) this.push(as, start);
        return;
      }
      if ((SYMBOLS as readonly string[]).includes(symbol)) {
        this.pos += length;
        this.push(symbol as Sym, start);
        return;
      }
    }

    const quoted = this.match(FOREIGN_QUOTES);
    if (quoted) {
      this.pos += quoted.length;
      this.error('strings need straight double quotes', start, 'write "text"');
      return this.push('string', start, quoted.replaceAll(/['‘’“”„]/g, ''));
    }

    this.pos += char.length;
    if (char === '#') {
      while (this.pos < this.text.length && this.text[this.pos] !== '\n') this.pos++;
      return this.error("'#' does not start a comment here", start, 'comments start with //');
    }
    this.error(`unexpected character '${char}'`, start);
  }

  private skipBlanks(): void {
    while (this.pos < this.text.length) {
      const char = this.text[this.pos]!;
      if (char === '\n') this.newline = true;
      else if (char === '/' && this.text[this.pos + 1] === '/') {
        const start = this.pos;
        while (this.pos < this.text.length && this.text[this.pos] !== '\n') this.pos++;
        const { length } = this.text.slice(start, this.pos).trimEnd();
        this.comments.push({ start, end: start + length });
        continue;
      } else if (char === '/' && this.text[this.pos + 1] === '*') {
        this.blockComment();
        continue;
      } else if (!/\s/.test(char)) return;
      this.pos++;
    }
  }

  private blockComment(): void {
    const start = this.pos;
    this.pos += 2;
    this.error(
      "'/*' does not start a comment here",
      start,
      'comments start with //, on every line',
    );
    const end = this.text.indexOf('*/', this.pos);
    this.pos = end < 0 ? this.text.length : end + 2;
    if (this.text.slice(start, this.pos).includes('\n')) this.newline = true;
  }

  private name(): void {
    const start = this.pos;
    while (this.pos < this.text.length) {
      const char = this.charAt(this.pos);
      if (!NAME_PART.test(char)) break;
      this.pos += char.length;
    }
    // Vietnamese letters can be typed as one code point or several; both must name the same variable.
    const name = this.text.slice(start, this.pos).normalize('NFC');
    if (KEYWORD_SET.has(name)) this.push(name as Keyword, start);
    else this.push('name', start, name);
  }

  private number(): void {
    const start = this.pos;
    const digits = this.match(NUMBER)!;
    this.pos += digits.length;
    if (this.pos < this.text.length && NAME_PART.test(this.charAt(this.pos))) {
      while (this.pos < this.text.length && NAME_PART.test(this.charAt(this.pos))) {
        this.pos += this.charAt(this.pos).length;
      }
      this.error(`'${this.text.slice(start, this.pos)}' is not a valid number or name`, start);
    }
    const value = Number(digits.replaceAll('_', ''));
    if (value === Infinity)
      this.error('this number is too large', start, 'the limit is about 1e308');
    this.push('number', start, '', value);
  }

  /**
   * Reads up to the closing quote or the next `${`. `start` is where this piece begins, `stringStart`
   * where the whole string does. After a `}` the piece belongs to the template that it closes.
   */
  private string(start: number, stringStart: number, resumed?: Template): void {
    const errorsBefore = this.diagnostics.length;
    let value = '';
    for (;;) {
      const char = this.text[this.pos];
      if (char === undefined || char === '\n') {
        const outer = this.templates.at(-1);
        if (!resumed && outer && !this.text.slice(outer.start, start).includes('\n')) {
          // In `"a ${b"` the last quote was meant to end the string, so the brace is what is missing.
          this.diagnostics.length = errorsBefore;
          this.templates.pop();
          this.pos = start + 1;
          this.push('templateEnd', start);
          this.templateNeverClosed(outer, false);
          return;
        }
        if (resumed && this.text.slice(resumed.start, start).includes('\n')) {
          this.templateNeverClosed(resumed);
        } else this.error('this string is never closed', stringStart, 'add a closing "');
        this.push(resumed ? 'templateEnd' : 'string', start, value);
        this.tokens.at(-1)!.broken = true;
        return;
      }
      if (char === '"') {
        this.pos++;
        this.push(resumed ? 'templateEnd' : 'string', start, value);
        return;
      }
      if (char === '$' && this.text[this.pos + 1] === '{') {
        this.templates.push({ stringStart, start: this.pos, braces: 0 });
        this.pos += 2;
        this.push(resumed ? 'templateMiddle' : 'templateStart', start, value);
        return;
      }
      if (char === '\\') value += this.escape();
      else {
        value += char;
        this.pos++;
      }
    }
  }

  /** When the end is unknown, everything after the `${` was read inside out and cannot be trusted. */
  private templateNeverClosed({ start }: Template, distrustTheRest = true): void {
    if (distrustTheRest) this.brokenFrom = Math.min(this.brokenFrom, start);
    this.diagnostics.push({
      kind: 'syntax',
      message: "this '${' is never closed",
      span: { start, end: start + 2 },
      hint: "add a '}' after the expression",
    });
  }

  private escape(): string {
    const start = this.pos;
    const unicode = /^\\u\{([0-9a-fA-F]{1,6})\}/.exec(this.text.slice(start, start + 12));
    if (unicode) {
      this.pos += unicode[0].length;
      const code = Number.parseInt(unicode[1]!, 16);
      if (code <= 0x10ffff) return String.fromCodePoint(code);
      this.error('there is no such Unicode character', start);
      return '';
    }
    const char = this.text[start + 1];
    if (char === undefined || char === '\n') {
      this.pos++;
      return '';
    }
    this.pos += 2;
    if (Object.hasOwn(ESCAPES, char)) return ESCAPES[char]!;
    this.error(`unknown escape '\\${char}'`, start, 'write \\\\ for a backslash');
    return char;
  }

  /** What a sticky pattern finds at the current position. */
  private match(pattern: RegExp): string | undefined {
    pattern.lastIndex = this.pos;
    return pattern.exec(this.text)?.[0];
  }

  private charAt(pos: number): string {
    return String.fromCodePoint(this.text.codePointAt(pos)!);
  }

  private push(type: TokenType, start: number, text = '', number = 0): void {
    const span = { start, end: this.pos };
    this.tokens.push({ type, span, text, number, newlineBefore: this.newline, broken: false });
    this.newline = false;
  }

  private error(message: string, start: number, hint?: string): void {
    this.diagnostics.push({ kind: 'syntax', message, span: { start, end: this.pos }, hint });
  }
}
