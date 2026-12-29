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

/** Spellings from other languages, with what to write instead. */
const FOREIGN_SYMBOLS: Record<string, string> = {
  '===': "use '=='",
  '!==': "use '!='",
  '&&': "use 'and'",
  '||': "use 'or'",
  '++': "use '+= 1'",
  '--': "use '-= 1'",
  '**': 'use pow(x, y)',
  '!': "use 'not'",
  "'": 'strings use double quotes: "text"',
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
}

const NAME_START = /[\p{L}_]/u;
const NAME_PART = /[\p{L}\p{M}\p{N}_]/u;
const DIGIT = /[0-9]/;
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
  diagnostics: Diagnostic[];
}

export function lex(text: string): LexResult {
  return new Lexer(text).run();
}

class Lexer {
  private readonly text: string;
  private readonly tokens: Token[] = [];
  private readonly diagnostics: Diagnostic[] = [];
  private pos = 0;
  private newline = false;
  /** One entry per open `${`, counting the braces opened inside it. */
  private readonly templates: number[] = [];

  constructor(text: string) {
    this.text = text;
  }

  run(): LexResult {
    for (;;) {
      this.skipBlanks();
      if (this.pos >= this.text.length) break;
      this.next();
    }
    this.push('end', this.pos);
    return { tokens: this.tokens, diagnostics: this.diagnostics };
  }

  private next(): void {
    const start = this.pos;
    const char = this.charAt(start);

    if (NAME_START.test(char)) return this.name();
    if (DIGIT.test(char)) return this.number();
    if (char === '"') {
      this.pos++;
      return this.string(start, false);
    }

    const open = this.templates.length - 1;
    if (open >= 0 && char === '{') this.templates[open]!++;
    if (open >= 0 && char === '}') {
      if (this.templates[open] === 0) {
        this.templates.pop();
        this.pos++;
        return this.string(start, true);
      }
      this.templates[open]!--;
    }

    for (const length of [3, 2, 1]) {
      const symbol = this.text.slice(start, start + length);
      const advice = Object.hasOwn(FOREIGN_SYMBOLS, symbol) && FOREIGN_SYMBOLS[symbol];
      // `a--b` and `a**b` are caught here too: neither means anything in this language.
      if (advice && symbol.length === length) {
        this.pos += length;
        this.error(`'${symbol}' is not an operator here`, start, advice);
        return;
      }
      if (symbol.length === length && (SYMBOLS as readonly string[]).includes(symbol)) {
        this.pos += length;
        this.push(symbol as Sym, start);
        return;
      }
    }

    this.pos += char.length;
    this.error(`unexpected character '${char}'`, start);
  }

  private skipBlanks(): void {
    while (this.pos < this.text.length) {
      const char = this.text[this.pos]!;
      if (char === '\n') this.newline = true;
      else if (char === '/' && this.text[this.pos + 1] === '/') {
        while (this.pos < this.text.length && this.text[this.pos] !== '\n') this.pos++;
        continue;
      } else if (!/\s/.test(char)) return;
      this.pos++;
    }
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
    // `0..10` is a range, so a dot only belongs to the number when a digit follows.
    const match = /^[0-9][0-9_]*(\.[0-9][0-9_]*)?([eE][+-]?[0-9]+)?/.exec(
      this.text.slice(start, start + 400),
    )!;
    this.pos += match[0].length;
    if (this.pos < this.text.length && NAME_PART.test(this.charAt(this.pos))) {
      while (this.pos < this.text.length && NAME_PART.test(this.charAt(this.pos))) {
        this.pos += this.charAt(this.pos).length;
      }
      this.error(`'${this.text.slice(start, this.pos)}' is not a valid number or name`, start);
    }
    this.push('number', start, '', Number(match[0].replaceAll('_', '')));
  }

  /** Reads up to the closing quote or the next `${`. */
  private string(start: number, resumed: boolean): void {
    let value = '';
    for (;;) {
      const char = this.text[this.pos];
      if (char === undefined || char === '\n') {
        this.error('this string is never closed', start, 'add a closing "');
        this.push(resumed ? 'templateEnd' : 'string', start, value);
        return;
      }
      if (char === '"') {
        this.pos++;
        this.push(resumed ? 'templateEnd' : 'string', start, value);
        return;
      }
      if (char === '$' && this.text[this.pos + 1] === '{') {
        this.pos += 2;
        this.push(resumed ? 'templateMiddle' : 'templateStart', start, value);
        this.templates.push(0);
        return;
      }
      if (char === '\\') value += this.escape();
      else {
        value += char;
        this.pos++;
      }
    }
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

  private charAt(pos: number): string {
    return String.fromCodePoint(this.text.codePointAt(pos)!);
  }

  private push(type: TokenType, start: number, text = '', number = 0): void {
    const span = { start, end: this.pos };
    this.tokens.push({ type, span, text, number, newlineBefore: this.newline });
    this.newline = false;
  }

  private error(message: string, start: number, hint?: string): void {
    this.diagnostics.push({ kind: 'syntax', message, span: { start, end: this.pos }, hint });
  }
}
