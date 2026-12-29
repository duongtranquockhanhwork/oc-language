import type { FunctionProto } from '../../src/lang/bytecode.ts';
import type { Debugger } from '../../src/lang/debugger.ts';
import { disassemble } from '../../src/lang/disassembler.ts';
import { LoopCursor } from '../../src/lang/operators.ts';
import type { Diagnostic, Source } from '../../src/lang/source.ts';
import { inspectValue } from '../../src/lang/values.ts';
import type { StackValue } from '../../src/lang/vm.ts';

const MAX_TEXT = 160;
/** Deep recursion can leave thousands of calls on the stack. */
const MAX_SECTIONS = 40;

export function byId<T extends HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

/** Text only ever goes in as text, so programs cannot put markup on the page. */
export function element(tag: string, className = '', ...children: (Node | string)[]): HTMLElement {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children);
  return node;
}

function show(value: StackValue): string {
  if (value instanceof LoopCursor) return 'loop position';
  const text = inspectValue(value);
  return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…` : text;
}

/** Draws the state of the machine. Remembers what it drew, to mark what changed. */
export class Panels {
  private shownProto: FunctionProto | null = null;
  private rows = new Map<number, HTMLElement>();
  private values = new Map<string, string>();
  private nextValues = new Map<string, string>();

  render(debug: Debugger): void {
    this.nextValues = new Map();
    this.renderBytecode(debug);
    this.renderStack(debug);
    this.renderVariables(debug);
    this.values = this.nextValues;
  }

  clear(message: string): void {
    this.shownProto = null;
    byId('function-name').textContent = '';
    for (const id of ['bytecode', 'stack', 'variables']) {
      byId(id).replaceChildren(element('p', 'empty', message));
    }
  }

  private renderBytecode(debug: Debugger): void {
    const { machine } = debug;
    const panel = byId('bytecode');
    const frame = machine.depth > 0 ? machine.frame : null;
    const proto = frame?.closure.proto ?? this.shownProto;
    if (proto && proto !== this.shownProto) {
      this.shownProto = proto;
      byId('function-name').textContent = proto.isPrelude
        ? `${proto.name ?? 'fn'} (standard library)`
        : (proto.name ?? 'fn');
      this.rows = new Map();
      for (const { offset, name, operands, note } of disassemble(
        proto,
        machine.globalTable.names,
      )) {
        const cells = [String(offset), name, operands.join(' '), note];
        const row = element(
          'div',
          'instruction',
          ...cells.map((cell) => element('span', '', cell)),
        );
        row.classList.toggle('statement', proto.statements.has(offset));
        this.rows.set(offset, row);
      }
      panel.replaceChildren(...this.rows.values());
    }
    panel.querySelector('.now')?.classList.remove('now');
    const row = frame && this.rows.get(frame.ip);
    if (!row) return;
    row.classList.add('now');
    const { scrollTop, clientHeight } = panel;
    if (row.offsetTop < scrollTop || row.offsetTop + row.offsetHeight > scrollTop + clientHeight) {
      panel.scrollTop = row.offsetTop - clientHeight / 3;
    }
  }

  private renderStack(debug: Debugger): void {
    const sections = debug.stackSections();
    const nodes: Node[] = [];
    // The newest call goes on top, the way a stack is usually drawn.
    for (let i = sections.length - 1; i >= Math.max(0, sections.length - MAX_SECTIONS); i--) {
      const { fn, entries } = sections[i]!;
      nodes.push(element('p', 'section', element('code', '', fn)));
      for (let slot = entries.length - 1; slot >= 0; slot--) {
        const { name, value } = entries[slot]!;
        nodes.push(this.entry(`stack ${i} ${slot}`, name === '(loop)' ? '' : name, value));
      }
      if (entries.length === 0) nodes.push(element('p', 'empty', 'empty'));
    }
    if (sections.length > MAX_SECTIONS) {
      nodes.push(element('p', 'empty', `and ${sections.length - MAX_SECTIONS} more calls`));
    }
    if (nodes.length === 0) nodes.push(element('p', 'empty', 'Empty: the program has ended.'));
    byId('stack').replaceChildren(...nodes);
  }

  private renderVariables(debug: Debugger): void {
    const nodes: Node[] = [];
    const captured = debug.captured();
    if (captured.length > 0) {
      nodes.push(element('p', 'section', 'Captured by this function'));
      for (const { name, value } of captured)
        nodes.push(this.entry(`captured ${name}`, name, value));
    }
    const globals = debug.globals();
    if (globals.length > 0) nodes.push(element('p', 'section', 'Global'));
    for (const { name, value } of globals) nodes.push(this.entry(`global ${name}`, name, value));
    if (nodes.length === 0) nodes.push(element('p', 'empty', 'None yet.'));
    byId('variables').replaceChildren(...nodes);
  }

  private entry(key: string, name: string, value: StackValue): HTMLElement {
    const text = show(value);
    this.nextValues.set(key, text);
    const node = element('div', 'entry', element('span', '', name), element('span', '', text));
    if (this.values.size > 0 && this.values.get(key) !== text) node.classList.add('changed');
    return node;
  }
}

/** Shows errors below the output, each with its place, its hint and the calls that led to it. */
export function renderProblems(problems: Diagnostic[], source: Source): void {
  const nodes = problems.flatMap((problem) => {
    const { line, column } = source.position(problem.span.start);
    const lines = [
      element('p', '', element('strong', '', `Line ${line}, column ${column}: `), problem.message),
    ];
    if (problem.hint) lines.push(element('p', '', `Hint: ${problem.hint}`));
    const calls = (problem.trace ?? []).slice(0, 6);
    if (calls.length > 1) {
      const names = calls.map(({ fn, offset }) =>
        offset === null ? fn : `${fn} (line ${source.position(offset).line})`,
      );
      const more = (problem.trace?.length ?? 0) > calls.length ? ' …' : '';
      lines.push(element('p', '', `Called from: ${names.slice(1).join(' ← ')}${more}`));
    }
    return lines;
  });
  byId('problem').replaceChildren(...nodes);
}
