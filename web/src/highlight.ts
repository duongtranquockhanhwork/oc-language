import { KEYWORDS, lex, type Token } from '../../src/lang/lexer.ts';
import type { Span } from '../../src/lang/source.ts';
import { element } from './dom.ts';

const keywords: ReadonlySet<string> = new Set(KEYWORDS);

function colour({ type }: Token): string | null {
  if (keywords.has(type)) return 'tok-keyword';
  if (type === 'number') return 'tok-number';
  if (type === 'string' || type.startsWith('template')) return 'tok-string';
  return null;
}

/** The class name for each part of a program that is not plain text, in order. */
export function colours(text: string): (Span & { name: string })[] {
  const { tokens, comments } = lex(text);
  return [
    ...comments.map((span) => ({ ...span, name: 'tok-comment' })),
    ...tokens.flatMap((token) => {
      const name = colour(token);
      return name ? [{ ...token.span, name }] : [];
    }),
  ]
    .filter(({ start, end }) => end > start)
    .sort((a, b) => a.start - b.start);
}

/** A piece of code in colour, outside the editor. */
export function colouredCode(text: string): Node[] {
  const nodes: Node[] = [];
  let end = 0;
  for (const part of colours(text)) {
    nodes.push(new Text(text.slice(end, part.start)));
    nodes.push(element('span', part.name, text.slice(part.start, part.end)));
    end = part.end;
  }
  return [...nodes, new Text(text.slice(end))];
}
