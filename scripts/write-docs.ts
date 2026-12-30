import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { DOCS, signature } from '../src/lang/docs.ts';

/** The text of docs/functions.md. */
export function functionsPage(): string {
  const groups = DOCS.map(({ title, functions }) => {
    const entries = functions.map((doc) => {
      const examples = doc.examples.map(([program, result]) => {
        const comments = result ? result.split('\n').map((line) => `// ${line}`) : [];
        return [program, ...comments].join('\n');
      });
      return `### \`${signature(doc)}\`\n\n${doc.about}\n\n\`\`\`\n${examples.join('\n\n')}\n\`\`\``;
    });
    return `## ${title}\n\n${entries.join('\n\n')}`;
  });
  return `# Built-in functions

Parameters with a \`?\` may be left out, and \`...\` stands for any number of them. The comment under each
example is what it prints or what its value is.

<!-- Written by \`npm run docs\` from src/lang/docs.ts. -->

${groups.join('\n\n')}
`;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  writeFileSync(new URL('../docs/functions.md', import.meta.url), functionsPage());
}
