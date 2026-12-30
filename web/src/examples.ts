export interface Example {
  id: string;
  title: string;
  text: string;
}

const files = import.meta.glob<string>('../../examples/*.oc', {
  query: '?raw',
  import: 'default',
  eager: true,
});

/** The first line of every example is a comment with its title. */
export const EXAMPLES: Example[] = Object.keys(files)
  .sort()
  .map((path) => {
    const text = files[path]!.replaceAll('\r\n', '\n');
    const id = path.replace(/.*\//, '').replace('.oc', '');
    return { id, title: text.split('\n')[0]!.replace('// ', ''), text };
  });

EXAMPLES.push(
  {
    id: 'error',
    title: 'An error',
    text: `// An error

fn average(numbers) {
  return sum(numbers) / len(numbers)
}

print(average([4, 8, 9]))
print(average([]))
`,
  },
  {
    id: 'endless',
    title: 'An endless loop',
    text: `// An endless loop

// Press Run. The page keeps working, and you can stop, look around, and step from there.
let n = 27
let rounds = 0
while true {
  if n % 2 == 0 { n /= 2 } else { n = 3 * n + 1 }
  rounds += 1
}
`,
  },
);
