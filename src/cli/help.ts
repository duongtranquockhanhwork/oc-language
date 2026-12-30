import { DOCS, findDoc, signature } from '../lang/docs.ts';
import { closestName } from '../lang/source.ts';

/** All built-in functions by topic. */
export function listFunctions(): string {
  return DOCS.map(({ title, functions }) => {
    const names = functions.map((doc) => doc.name).join('  ');
    return `${title}\n  ${names}`;
  }).join('\n\n');
}

/** What a function does, or null when there is no such function. */
export function describeFunction(name: string): string | null {
  const doc = findDoc(name);
  if (!doc) return null;
  const examples = doc.examples.map(([program, result]) => {
    const lines = [...program.split('\n'), ...(result ? result.split('\n') : ['']).map(comment)];
    return lines.filter((line) => line !== '').map((line) => `  ${line}`);
  });
  return [signature(doc), `  ${doc.about}`, ...examples.map((e) => `\n${e.join('\n')}`)].join('\n');
}

export function unknownFunction(name: string): string {
  const names = DOCS.flatMap((group) => group.functions.map((doc) => doc.name));
  const similar = closestName(name, names);
  return `there is no function '${name}'${similar ? `, did you mean '${similar}'?` : ''}`;
}

function comment(line: string): string {
  return line && `// ${line}`;
}
