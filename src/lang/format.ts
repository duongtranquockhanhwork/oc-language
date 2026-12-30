import type { Token, TokenType } from './lexer.ts';
import { type Layout, parse } from './parser.ts';
import { CompileError, type Span } from './source.ts';

/** One replacement in a text. */
export interface Edit extends Span {
  insert: string;
}

const INDENT = 2;
/** `"a ${x} b ${y} c"` has the pieces `"a ${`, `} b ${` and `} c"`, so the middle one does both. */
const OPENING = new Set<TokenType>(['(', '[', '{', 'templateStart', 'templateMiddle']);
const CLOSING = new Set<TokenType>([')', ']', '}', 'templateMiddle', 'templateEnd']);
const NO_SPACE_AFTER = new Set<TokenType>(['(', '[', '.', '..', 'templateStart', 'templateMiddle']);
const NO_SPACE_BEFORE = new Set<TokenType>([
  ')',
  ']',
  'templateMiddle',
  'templateEnd',
  ',',
  ';',
  ':',
  '.',
  '..',
]);

/** Lays out a program in the usual style. Throws a CompileError when it has a syntax error. */
export function format(text: string): string {
  let result = '';
  let position = 0;
  for (const { start, end, insert } of formatEdits(text)) {
    result += text.slice(position, start) + insert;
    position = end;
  }
  return result + text.slice(position);
}

/**
 * The changes that `format` makes. Only the space between tokens changes, so an editor that applies
 * them keeps the cursor and the breakpoints where they are. Line breaks stay where the author put
 * them, except that a body with a line break in it gets its braces on lines of their own.
 */
export function formatEdits(text: string): Edit[] {
  const { layout, diagnostics } = parse(text);
  if (diagnostics.length > 0) throw new CompileError(diagnostics);
  return new Formatter(text, layout).run();
}

/** A token, or a comment when there is no `token`. */
interface Piece {
  span: Span;
  token?: Token;
}

interface OpenBracket {
  token: Token;
  /** Indentation of the line it belongs to. The closing bracket goes back to it. */
  base: number;
}

class Formatter {
  private readonly text: string;
  private readonly layout: Layout;
  private readonly pieces: Piece[];
  /** Both braces of each body that has a line break in it. */
  private readonly brokenBraces = new Set<Token>();
  private readonly open: OpenBracket[] = [];
  /** Indentation of the line that each token is on. */
  private readonly indents = new Map<Token, number>();
  /** Indentation of the current line. */
  private indent = 0;
  /** The last token so far, whatever comments came after it. */
  private previous: Token | undefined;

  constructor(text: string, layout: Layout) {
    this.text = text;
    this.layout = layout;
    const tokens = layout.tokens.filter((_, i) => !this.isSuperfluous(i));
    this.findBrokenBraces(tokens);
    this.pieces = [
      ...tokens.map((token) => ({ span: token.span, token })),
      ...layout.comments.map((span) => ({ span })),
    ].sort((a, b) => a.span.start - b.span.start);
  }

  run(): Edit[] {
    const lineEnd = this.text.includes('\r\n') ? '\r\n' : '\n';
    const edits: Edit[] = [];
    let start = 0;
    this.pieces.forEach(({ span, token }, i) => {
      const insert = this.gap(i).replaceAll('\n', lineEnd);
      if (this.text.slice(start, span.start) !== insert) {
        edits.push({ start, end: span.start, insert });
      }
      if (token) this.enter(token);
      start = span.end;
    });
    return edits;
  }

  /** A `;` at the end of a line, or of a body, separates nothing. */
  private isSuperfluous(index: number): boolean {
    const { tokens } = this.layout;
    if (tokens[index]!.type !== ';') return false;
    const before = tokens[index - 1]?.type;
    const after = tokens[index + 1]!;
    const isLast = after.newlineBefore || [';', '}', 'end'].includes(after.type);
    return isLast || before === undefined || before === '{';
  }

  private findBrokenBraces(tokens: Token[]): void {
    const open: Token[] = [];
    for (const token of tokens) {
      if ((token.type !== '{' && token.type !== '}') || this.layout.maps.has(token)) continue;
      if (token.type === '{') {
        open.push(token);
        continue;
      }
      const start = open.pop()!;
      if (this.text.slice(start.span.end, token.span.start).includes('\n')) {
        this.brokenBraces.add(start).add(token);
      }
    }
  }

  /** What goes in front of a piece. */
  private gap(index: number): string {
    const { token } = this.pieces[index]!;
    if (index === 0) return '';
    if (token?.type === 'end') return '\n';
    const breaks = this.lineBreaks(index);
    if (breaks > 0) {
      this.indent = this.indentation(index);
      return '\n'.repeat(breaks) + ' '.repeat(this.indent);
    }
    return !token || this.isSpaced(this.previous!, token) ? ' ' : '';
  }

  /** 0: same line as the piece before it. 2: a blank line in between. */
  private lineBreaks(index: number): number {
    const { span, token } = this.pieces[index]!;
    const before = this.pieces[index - 1]!;
    const breaks = this.text.slice(before.span.end, span.start).split('\n').length - 1;
    if (token && before.token) {
      // A body starts on the line of its `if` or `fn`.
      if (token.type === '{' && this.layout.owners.has(token)) return 0;
      const opens = before.token.type === '{' && this.brokenBraces.has(before.token);
      const closes = token.type === '}' && this.brokenBraces.has(token);
      if (opens || closes) return 1;
    }
    const isEdge = (before.token && isOpening(before.token)) || (token && isClosing(token));
    return Math.min(breaks, isEdge ? 1 : 2);
  }

  private indentation(index: number): number {
    const { token } = this.pieces[index]!;
    // A comment lines up with the code after it, or with the rest of the body when it comes last.
    const next = token ?? this.pieces.slice(index).find((piece) => piece.token)!.token!;
    const owner = this.layout.owners.get(next);
    if (owner) return this.indents.get(owner)!;

    const bracket = this.open.at(-1);
    if (bracket && token && isClosing(token)) return bracket.base;
    const base = bracket ? bracket.base + INDENT : 0;
    return isClosing(next) || this.startsItem(next) ? base : base + INDENT;
  }

  /** Whether a token starts a statement or an item of a list, rather than going on with one. */
  private startsItem(token: Token): boolean {
    const { statements, attached } = this.layout;
    const { previous } = this;
    if (!previous || token.type === 'end' || statements.has(token)) return true;
    if (previous.type === ',' || isOpening(previous)) return true;
    // Parentheses around a calculation already set it apart.
    const bracket = this.open.at(-1)?.token;
    return bracket?.type === '(' && !attached.has(bracket);
  }

  private isSpaced(before: Token, token: Token): boolean {
    const { attached, negations, maps } = this.layout;
    // Two minus signs in a row would become `--`.
    if (negations.has(before)) return token.type === '-';
    if (attached.has(token)) return false;
    if (NO_SPACE_AFTER.has(before.type) || NO_SPACE_BEFORE.has(token.type)) return false;
    return !(before.type === '{' && maps.has(before)) && !(token.type === '}' && maps.has(token));
  }

  /** Keeps track of brackets and indentation. */
  private enter(token: Token): void {
    this.previous = token;
    this.indents.set(token, this.indent);
    if (isClosing(token)) this.open.pop();
    if (isOpening(token)) {
      const owner = this.layout.owners.get(token);
      this.open.push({ token, base: owner ? this.indents.get(owner)! : this.indent });
    }
  }
}

function isOpening(token: Token): boolean {
  return OPENING.has(token.type);
}

function isClosing(token: Token): boolean {
  return CLOSING.has(token.type);
}
