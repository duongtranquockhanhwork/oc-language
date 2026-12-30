import type { Debugger, Variable } from '../../src/lang/debugger.ts';
import { LoopCursor } from '../../src/lang/operators.ts';
import { inspectValue } from '../../src/lang/values.ts';
import type { StackValue } from '../../src/lang/vm.ts';
import { byId, element } from './dom.ts';

const MAX_TEXT = 160;
/** Deep recursion can leave thousands of calls on the stack. */
const MAX_SECTIONS = 40;
/** Arrays of numbers up to this length are drawn as bars. */
const MAX_BARS = 64;

/** Draws the stack and the variables. Remembers what it drew, to mark what changed. */
export class MemoryView {
  private values = new Map<string, string>();
  private nextValues = new Map<string, string>();

  render(debug: Debugger): void {
    this.nextValues = new Map();
    this.renderStack(debug);
    this.renderVariables(debug);
    this.values = this.nextValues;
  }

  clear(message: string): void {
    this.values = new Map();
    for (const id of ['stack', 'variables']) byId(id).replaceChildren(empty(message));
  }

  private renderStack(debug: Debugger): void {
    const sections = debug.stackSections();
    const nodes: Node[] = [];
    // The newest call goes on top, the way a stack is usually drawn.
    for (let i = sections.length - 1; i >= Math.max(0, sections.length - MAX_SECTIONS); i--) {
      const { fn, entries } = sections[i]!;
      const rows = entries.map(({ name, value }, slot) =>
        this.entry(`stack ${i} ${slot}`, name === '(loop)' ? '' : name, value, false),
      );
      const content = rows.length > 0 ? rows.reverse() : [empty('nothing yet')];
      nodes.push(element('section', 'call', element('h3', '', fn), ...content));
    }
    if (sections.length > MAX_SECTIONS) {
      nodes.push(empty(`and ${(sections.length - MAX_SECTIONS).toLocaleString('en')} more calls`));
    }
    if (nodes.length === 0) nodes.push(empty('Empty: the program has ended.'));
    byId('stack').replaceChildren(...nodes);
  }

  private renderVariables(debug: Debugger): void {
    // At the top level of a program, its variables are the globals.
    const isInside = debug.machine.depth > 1;
    const groups: [title: string, variables: Variable[]][] = [
      [isInside ? 'In this function' : 'In this block', debug.locals()],
      ['Captured from outside', debug.captured()],
      ['Global', debug.globals()],
    ];
    const nodes = groups
      .filter(([, variables]) => variables.length > 0)
      .map(([title, variables]) => {
        const rows = variables.map(({ name, value }, i) =>
          this.entry(`${title} ${i} ${name}`, name, value, true),
        );
        return element('section', '', element('h3', '', title), ...rows);
      });
    byId('variables').replaceChildren(...(nodes.length > 0 ? nodes : [empty('None yet.')]));
  }

  private entry(key: string, name: string, value: StackValue, withBars: boolean): HTMLElement {
    const text = shortText(value);
    this.nextValues.set(key, text);
    const node = element('div', 'entry', element('span', '', name), element('span', '', text));
    if (this.values.size > 0 && this.values.get(key) !== text) node.classList.add('changed');
    if (withBars && isDrawable(value)) node.append(bars(value));
    return node;
  }
}

export function shortText(value: StackValue): string {
  if (value instanceof LoopCursor) return value.progress;
  const text = inspectValue(value);
  return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…` : text;
}

function empty(text: string): HTMLElement {
  return element('p', 'empty', text);
}

function isDrawable(value: StackValue): value is number[] {
  return (
    Array.isArray(value) &&
    value.length > 2 &&
    value.length <= MAX_BARS &&
    value.every((item) => typeof item === 'number' && Number.isFinite(item)) &&
    value.some((item) => item !== value[0])
  );
}

/** A small bar chart, which makes sorting visible. Bars stand on zero. */
function bars(numbers: number[]): HTMLElement {
  const top = Math.max(0, ...numbers);
  const bottom = Math.min(0, ...numbers);
  const share = (n: number) => `${(n / (top - bottom)) * 100}%`;
  const columns = numbers.map((n) => {
    const bar = element('i');
    bar.style.height = share(Math.abs(n));
    bar.style.bottom = share(Math.min(n, 0) - bottom);
    return element('span', '', bar);
  });
  const chart = element('div', 'bars', ...columns);
  chart.ariaHidden = 'true';
  return chart;
}
