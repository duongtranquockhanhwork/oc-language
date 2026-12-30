import { DOCS, type FunctionDoc, signature } from '../../src/lang/docs.ts';
import { byId, element } from './dom.ts';
import { colouredCode } from './highlight.ts';

const SNIPPETS: [title: string, code: string][] = [
  [
    'Variables and text',
    'let age = 20\nage += 1\nprint("Next year: ${age + 1}")\nlet nothing = nil // no value',
  ],
  [
    'Conditions',
    'if age >= 18 and not busy {\n  print("come in")\n} else if age > 12 {\n  print("almost")\n}\nlet size = if n < 10 { "small" } else { "big" }',
  ],
  [
    'Loops',
    'for i in 0..3 { print(i) } // 0 1 2\nfor x in list { print(x) }\nfor key, value in map { }\nwhile true { break }',
  ],
  [
    'Functions',
    'fn area(w, h) { return w * h }\nlet double = fn(x) => x * 2\nprint(map([1, 2], double))',
  ],
  ['Arrays', 'let list = [3, 1, 2]\nlist[0] = 5\npush(list, 4)\nprint(len(list), sort(list))'],
  [
    'Maps',
    'let user = {name: "An", "phone no": 5}\nuser.name = "Bình"\nprint(user["phone no"])\nget(user, "email", "none")',
  ],
  [
    'Errors',
    'try {\n  fail("no more tea")\n} catch error {\n  print(error.message, error.line)\n}',
  ],
  ['Input', 'let line = input("Your name: ")\nwhile line != nil {\n  line = input()\n}'],
];

const KEYS: [keys: string, action: string][] = [
  ['Ctrl+Enter', 'run, stop or continue'],
  ['F10', 'step to the next statement'],
  ['F9', 'step back'],
  ['F11', 'step over a call'],
  ['Shift+F11', 'step out of the function'],
  ['F8', 'breakpoint on this line'],
  ['Ctrl+/', 'comment the line out'],
  ['Shift+Alt+F', 'format'],
];

/** What a function does, for the guide and for the boxes in the editor. */
export function describeDoc(doc: FunctionDoc): HTMLElement {
  const examples = doc.examples.map(([program, result]) => {
    const code = element('pre', '', ...colouredCode(program));
    if (result) code.append('\n', element('span', 'result', result));
    return code;
  });
  return element(
    'section',
    'function',
    element('h4', '', signature(doc)),
    element('p', '', doc.about),
    ...examples,
  );
}

export function renderGuide(): void {
  const snippets = SNIPPETS.map(([title, code]) =>
    element('section', '', element('h3', '', title), element('pre', '', ...colouredCode(code))),
  );
  const keys = KEYS.map(([key, action]) =>
    element('div', '', element('dt', '', element('kbd', '', key)), element('dd', '', action)),
  );

  const groups = DOCS.map(({ title, functions }) => {
    const items = functions.map((doc) => ({ doc, node: describeDoc(doc) }));
    const grid = element('div', 'grid', ...items.map(({ node }) => node));
    return {
      items,
      node: element('section', 'group-of-functions', element('h3', '', title), grid),
    };
  });
  const nothing = element('p', 'nothing', 'No function matches. Try a shorter word.');
  nothing.hidden = true;
  const search = element('input');
  search.type = 'search';
  search.id = 'search';
  search.placeholder = 'Search, for example: list';
  search.addEventListener('input', () => {
    const wanted = search.value.trim().toLowerCase();
    for (const { items, node } of groups) {
      for (const item of items) {
        item.node.hidden = !`${item.doc.name} ${item.doc.about}`.toLowerCase().includes(wanted);
      }
      node.hidden = items.every((item) => item.node.hidden);
    }
    nothing.hidden = groups.some(({ node }) => !node.hidden);
  });
  const label = element('label', '', 'Built-in functions');
  label.htmlFor = search.id;

  byId('guide').append(
    element('h2', '', 'The language on one page'),
    element('div', 'grid snippets', ...snippets),
    element('div', 'finder', element('h2', '', label), search),
    ...groups.map(({ node }) => node),
    nothing,
    element('h2', '', 'Keys'),
    element('dl', '', ...keys),
    element(
      'p',
      '',
      'Click to the left of a line number to set a breakpoint: Run and Play stop there.',
    ),
  );
}
