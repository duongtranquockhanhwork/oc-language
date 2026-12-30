import type { Binding, FunctionNode } from '../../src/lang/ast.ts';
import { type FunctionProto, INSTRUCTIONS } from '../../src/lang/bytecode.ts';
import type { Debugger } from '../../src/lang/debugger.ts';
import { disassemble } from '../../src/lang/disassembler.ts';
import { lex } from '../../src/lang/lexer.ts';
import { parse } from '../../src/lang/parser.ts';
import type { Span } from '../../src/lang/source.ts';
import { byId, element, reveal, Tabs } from './dom.ts';

const FORMS = { bytecode: 'Bytecode', tree: 'Syntax tree', tokens: 'Tokens' };
const instructions = new Map(INSTRUCTIONS.map((info) => [info.name, info]));

interface Row {
  node: HTMLElement;
  name: string;
  span: Span;
}

/** Shows what the program is turned into: tokens, then a syntax tree, then bytecode. */
export class CodeView {
  private readonly panel = byId('code');
  private readonly picker = byId<HTMLSelectElement>('function');
  private readonly tabs: Tabs;
  private readonly point: (span: Span | null) => void;
  /** The standard library is not in the list, but single steps do go there. */
  private readonly libraryOption = element('option');
  private debug: Debugger | null = null;
  /** The function on show, and its rows by code offset. */
  private proto: FunctionProto | null = null;
  private rows = new Map<number, Row>();
  /** The user's functions, in the order of the picker. */
  private functions: FunctionProto[] = [];
  private cursorLine = 0;

  /** `point` marks a piece of the source while the mouse is on what it turned into. */
  constructor(point: (span: Span | null) => void) {
    this.point = point;
    this.tabs = new Tabs(byId('code-tabs'), FORMS, () => this.draw());
    this.picker.addEventListener('change', () => {
      this.showFunction(this.functions[Number(this.picker.value)]!);
    });
    this.panel.addEventListener('mouseleave', () => {
      this.point(null);
      this.explainCurrent();
    });
  }

  /** Shows another program, or a message when there is none. */
  open(debug: Debugger | null): void {
    this.debug = debug;
    this.proto = null;
    this.functions = debug ? collect(debug.program.main) : [];
    this.picker.replaceChildren(
      ...this.functions.map((proto, i) => {
        const option = element('option', '', proto.name ?? 'fn');
        option.value = String(i);
        return option;
      }),
      this.libraryOption,
    );
    this.draw();
  }

  /** Marks the instruction that runs next. */
  render(): void {
    if (this.tabs.selected !== 'bytecode' || !this.debug) return;
    const { machine } = this.debug;
    const frame = machine.depth > 0 ? machine.frame : null;
    this.showFunction(frame?.closure.proto ?? this.proto ?? this.functions[0]!);
    this.panel.querySelector('.now')?.classList.remove('now');
    const row = frame && this.rows.get(frame.ip);
    if (row) {
      row.node.classList.add('now');
      reveal(this.panel, row.node.offsetTop, row.node.offsetHeight);
    }
    this.explainCurrent();
  }

  /** Marks the instructions that a line of the source turned into. */
  showLine(line: number): void {
    this.cursorLine = line;
    const { debug } = this;
    if (!debug) return;
    for (const { node, span } of this.rows.values()) {
      const isPrelude = this.proto!.isPrelude;
      const isOnLine = !isPrelude && debug.source.position(span.start).line === line;
      node.classList.toggle('linked', isOnLine);
    }
  }

  private draw(): void {
    const { debug, panel } = this;
    panel.parentElement!.dataset.form = debug ? this.tabs.selected : 'none';
    panel.scrollTop = 0;
    this.proto = null;
    this.rows = new Map();
    byId('explanation').textContent = '';
    if (!debug) {
      const message = 'The program has an error. Once it is fixed, its compiled form shows here.';
      panel.replaceChildren(element('p', 'empty', message));
    } else if (this.tabs.selected === 'bytecode') this.render();
    else if (this.tabs.selected === 'tree') panel.replaceChildren(...this.tree(debug.source.text));
    else panel.replaceChildren(...this.tokens(debug.source.text));
  }

  private showFunction(proto: FunctionProto): void {
    if (proto === this.proto) return;
    this.proto = proto;
    const { globalTable } = this.debug!.machine;
    this.libraryOption.hidden = !proto.isPrelude;
    this.libraryOption.textContent = `${proto.name ?? 'fn'} (standard library)`;
    this.picker.selectedIndex = proto.isPrelude
      ? this.functions.length
      : this.functions.indexOf(proto);
    this.rows = new Map();
    for (const { offset, name, operands, note } of disassemble(proto, globalTable.names)) {
      const cells = [String(offset), name, operands.join(' '), note];
      const node = element('div', 'instruction', ...cells.map((cell) => element('span', '', cell)));
      node.classList.toggle('statement', proto.statements.has(offset));
      const row = { node, name, span: proto.spans[offset]! };
      node.addEventListener('mouseenter', () => {
        if (!proto.isPrelude) this.point(row.span);
        this.explain(row);
      });
      this.rows.set(offset, row);
    }
    this.panel.replaceChildren(...[...this.rows.values()].map(({ node }) => node));
    this.panel.scrollTop = 0;
    this.showLine(this.cursorLine);
    this.explainCurrent();
  }

  private explainCurrent(): void {
    const { machine } = this.debug ?? {};
    const isShown = machine && machine.depth > 0 && machine.frame.closure.proto === this.proto;
    this.explain(isShown ? this.rows.get(machine.frame.ip) : undefined);
  }

  private explain(row: Row | undefined): void {
    const parts: Node[] = [];
    if (row) {
      const { name, about, effect } = instructions.get(row.name)!;
      parts.push(element('strong', '', name), new Text(` ${about}`));
      const [before, after] = effect.split('->').map((side) => side.trim() || 'nothing');
      if (before !== after) {
        const change = element('code', '', `${before} → ${after}`);
        parts.push(element('span', '', 'On the stack: ', change));
      }
    }
    byId('explanation').replaceChildren(...parts);
  }

  /** One row for each line of the program. */
  private tokens(text: string): Node[] {
    const rows: HTMLElement[] = [];
    for (const { type, span, newlineBefore } of lex(text).tokens) {
      if (type === 'end') break;
      if (newlineBefore || rows.length === 0) rows.push(element('div', 'token-row'));
      const code = text.slice(span.start, span.end);
      const kind = type !== code ? type : /^\w/.test(type) ? 'keyword' : 'symbol';
      const label = kind.replace('template', 'string ').toLowerCase();
      const node = element('span', 'token', element('code', '', code), element('small', '', label));
      this.link(node, span);
      rows.at(-1)!.append(node);
    }
    return rows;
  }

  private tree(text: string): Node[] {
    return parse(text).program.map((stmt) => this.branch('', stmt));
  }

  /**
   * One node of the syntax tree with everything below it. This goes by the shape of the nodes, so it
   * does not have to know every kind there is.
   */
  private branch(role: string, node: object): HTMLElement {
    const facts: string[] = [];
    const children: HTMLElement[] = [];
    const add = (key: string, value: unknown) => {
      if (Array.isArray(value)) for (const item of value) add(key, item);
      else if (key === 'value' && typeof value !== 'object') facts.push(JSON.stringify(value));
      else if (value === null) facts.push(key === 'value' ? 'nil' : '');
      else if (typeof value !== 'object') facts.push(String(value));
      else if (key === 'binding' || key === 'bindings') facts.push((value as Binding).name);
      else if (key === 'fn') {
        // The function belongs to this node, so its parts are shown as parts of this node.
        const { params, body } = value as FunctionNode;
        facts.push(`(${params.map(({ name }) => name).join(', ')})`);
        add('', body.body);
      } else children.push(this.branch(role === '' || 'kind' in node ? key : '', value as object));
    };
    const { kind = '', span, header, ...parts } = node as Record<string, unknown>;
    for (const [key, value] of Object.entries(parts)) add(key, value);

    const label = element(
      children.length > 0 ? 'summary' : 'div',
      '',
      ...(role ? [element('small', '', `${role} `)] : []),
      element('strong', '', kind === 'fnDecl' ? 'fn' : String(kind)),
      element('code', '', ` ${facts.join(' ').trim()}`),
    );
    if (span) this.link(label, span as Span);
    if (children.length === 0) return label;
    const details = element('details', '', label, ...children);
    details.open = true;
    return details;
  }

  private link(node: HTMLElement, span: Span): void {
    node.addEventListener('mouseenter', () => this.point(span));
  }
}

/** A function and all functions inside it, in the order of the source. */
function collect(proto: FunctionProto): FunctionProto[] {
  return [proto, ...proto.protos.flatMap(collect)];
}
