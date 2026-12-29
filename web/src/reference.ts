import { BUILTINS } from '../../src/lang/builtins.ts';
import { compilePrelude, GlobalTable } from '../../src/lang/compiler.ts';
import { byId, element } from './panels.ts';

const SNIPPETS: [title: string, code: string][] = [
  [
    'Variables and text',
    'let age = 20\nage += 1\nprint("Next year: ${age + 1}")\nlet nothing = nil   // no value',
  ],
  [
    'Conditions',
    'if age >= 18 and not busy {\n  print("come in")\n} else if age > 12 {\n  print("almost")\n}',
  ],
  [
    'Loops',
    'for i in 0..3 { print(i) }     // 0 1 2\nfor x in list { print(x) }\nfor key, value in map { }\nwhile true { break }',
  ],
  ['Functions', 'fn area(w, h) { return w * h }\nlet double = fn(x) => x * 2\nmap([1, 2], double)'],
  ['Arrays', 'let list = [3, 1, 2]\nlist[0] = 5\npush(list, 4)\nprint(len(list), sort(list))'],
  [
    'Maps',
    'let user = {name: "An", "phone no": 5}\nuser.name = "Bình"\nget(user, "email", "none")',
  ],
];

export function renderReference(): void {
  const globals = new GlobalTable();
  compilePrelude(globals);
  const names = [...BUILTINS.map((b) => b.name), ...globals.names].sort();
  byId('reference').append(
    element('h2', '', 'The language on one page'),
    element(
      'div',
      'snippets',
      ...SNIPPETS.map(([title, code]) =>
        element('section', '', element('h3', '', title), element('pre', '', code)),
      ),
    ),
    element('p', 'functions', 'Built-in functions: ', element('code', '', names.join(', '))),
    element(
      'p',
      'functions',
      'Click to the left of a line number to set a breakpoint. Ctrl+Enter runs, F10 steps, F9 goes back.',
    ),
  );
}
