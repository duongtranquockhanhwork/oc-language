import {
  autocompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult,
  closeBrackets,
  closeBracketsKeymap,
  completionKeymap,
} from '@codemirror/autocomplete';
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
  toggleComment,
} from '@codemirror/commands';
import { bracketMatching, indentService, indentUnit } from '@codemirror/language';
import { type Diagnostic as LintDiagnostic, setDiagnostics } from '@codemirror/lint';
import {
  type ChangeSet,
  EditorState,
  type Extension,
  type Range,
  RangeSet,
  RangeSetBuilder,
  StateEffect,
  type StateEffectType,
  StateField,
  type Text,
} from '@codemirror/state';
import {
  Decoration,
  type DecorationSet,
  drawSelection,
  EditorView,
  GutterMarker,
  gutter,
  hoverTooltip,
  keymap,
  lineNumbers,
  ViewPlugin,
  type ViewUpdate,
} from '@codemirror/view';
import { DOCS } from '../../src/lang/docs.ts';
import type { Edit } from '../../src/lang/format.ts';
import { KEYWORDS, lex } from '../../src/lang/lexer.ts';
import type { Diagnostic, Span } from '../../src/lang/source.ts';
import { reveal } from './dom.ts';
import { describeDoc } from './guide.ts';
import { colours } from './highlight.ts';

/** Colours the text with the language's own lexer, so the two can never disagree. */
function highlight(text: string): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  for (const { start, end, name } of colours(text)) {
    builder.add(start, end, Decoration.mark({ class: name }));
  }
  return builder.finish();
}

const highlighter = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = highlight(view.state.doc.toString());
    }
    update(update: ViewUpdate) {
      if (update.docChanged) this.decorations = highlight(update.state.doc.toString());
    }
  },
  { decorations: (plugin) => plugin.decorations },
);

const setCurrent = StateEffect.define<Span | null>();
const setPointed = StateEffect.define<Span | null>();

/** Marks one place in the text. Any edit removes the mark. */
function marker(effect: StateEffectType<Span | null>, name: string, withLine: boolean): Extension {
  return StateField.define<DecorationSet>({
    create: () => Decoration.none,
    update(marks, transaction) {
      const { doc } = transaction.state;
      for (const { value } of transaction.effects.filter((other) => other.is(effect))) {
        if (!value) return Decoration.none;
        const start = Math.min(value.start, doc.length);
        const end = Math.min(value.end, doc.length);
        const ranges: Range<Decoration>[] = [];
        if (withLine) {
          const line = Decoration.line({ class: `${name}-line` });
          ranges.push(line.range(doc.lineAt(start).from));
        }
        if (end > start) ranges.push(Decoration.mark({ class: name }).range(start, end));
        return Decoration.set(ranges);
      }
      return transaction.docChanged ? Decoration.none : marks;
    },
    provide: (field) => EditorView.decorations.from(field),
  });
}

const toggleBreakpoint = StateEffect.define<number>();
const breakpointMarker = new (class extends GutterMarker {
  override toDOM() {
    const dot = document.createElement('span');
    dot.className = 'breakpoint';
    dot.textContent = '●';
    return dot;
  }
})();

/** The starts of the lines with a breakpoint. */
const breakpoints = StateField.define<ReadonlySet<number>>({
  create: () => new Set(),
  update(set, { effects, changes, docChanged, startState, newDoc }) {
    let next = set;
    if (docChanged && set.size > 0) {
      next = new Set(
        [...set].flatMap((position) => moveLine(position, startState, changes, newDoc)),
      );
    }
    for (const effect of effects) {
      if (!effect.is(toggleBreakpoint)) continue;
      const others = [...next].filter((position) => position !== effect.value);
      next = new Set(next.has(effect.value) ? others : [...others, effect.value]);
    }
    return next;
  },
});

/** Where a line starts after a change, or nothing when it was deleted. It is where its code is. */
function moveLine(
  position: number,
  before: EditorState,
  changes: ChangeSet,
  after: Text,
): number[] {
  const line = before.doc.lineAt(position);
  const from = changes.mapPos(line.from + Math.max(0, line.text.search(/\S/)), 1);
  const to = changes.mapPos(line.to, -1);
  return from < to || line.length === 0 ? [after.lineAt(from).from] : [];
}

/** Names from the program, keywords and built-in functions. */
function complete(context: CompletionContext): CompletionResult | null {
  const word = context.matchBefore(/[\p{L}_][\p{L}\p{M}\p{N}_]*/u);
  if (!word || context.state.sliceDoc(word.from - 1, word.from) === '.') return null;
  const { tokens, comments } = lex(context.state.doc.toString());
  const inText = tokens.find(({ span }) => span.start < word.from && word.from < span.end);
  if (inText || comments.some(({ start, end }) => start < word.from && word.from <= end)) {
    return null;
  }
  const own = tokens.filter(({ type, span }) => type === 'name' && span.start !== word.from);
  const known = new Set(functionOptions.map(({ label }) => label));
  const names = new Set(own.map(({ text }) => text).filter((name) => !known.has(name)));
  return {
    from: word.from,
    options: [
      ...[...names].map((label) => ({ label, type: 'variable' })),
      ...KEYWORDS.map((label) => ({ label, type: 'keyword' })),
      ...functionOptions,
    ],
    validFor: /^[\p{L}\p{M}\p{N}_]*$/u,
  };
}

const functionOptions: Completion[] = DOCS.flatMap(({ functions }) =>
  functions.map((doc) => ({
    label: doc.name,
    type: 'function',
    info: () => describeDoc(doc),
    apply: (view, _, from, to) => {
      const isCalled = view.state.sliceDoc(to, to + 1) === '(' || doc.name === 'pi';
      const insert = isCalled ? doc.name : `${doc.name}()`;
      const cursor = from + insert.length - (isCalled || doc.params.length === 0 ? 0 : 1);
      view.dispatch({ changes: { from, to, insert }, selection: { anchor: cursor } });
    },
  })),
);

const indentation = indentService.of((context, position) => {
  const line = context.state.doc.lineAt(position);
  const before = line.text.slice(0, position - line.from);
  const indent = /^ */.exec(line.text)![0].length;
  return /[{[(]\s*$/.test(before) ? indent + 2 : indent;
});

export interface EditorOptions {
  onEdit: () => void;
  onBreakpoints: () => void;
  /** The cursor moved to another line, counted from 1. */
  onLine: (line: number) => void;
  /** What to show about the name under the mouse. */
  explain: (name: string) => HTMLElement | null;
  format: () => void;
}

export class Editor {
  private readonly view: EditorView;
  private readonly options: EditorOptions;
  /** Set while the page itself replaces the text, which is not an edit by the user. */
  private isLoading = false;

  constructor(parent: HTMLElement, options: EditorOptions) {
    this.options = options;
    this.view = new EditorView({ parent, state: this.newState('') });
  }

  private newState(text: string): EditorState {
    const { options } = this;
    const run = (action: () => void) => () => {
      action();
      return true;
    };
    return EditorState.create({
      doc: text,
      extensions: [
        breakpoints,
        gutter({
          class: 'cm-breakpoints',
          renderEmptyElements: true,
          markers: ({ state }) =>
            RangeSet.of(
              [...state.field(breakpoints)].map((position) => breakpointMarker.range(position)),
              true,
            ),
          domEventHandlers: {
            mousedown: (view, line) => {
              view.dispatch({ effects: toggleBreakpoint.of(line.from) });
              return true;
            },
          },
        }),
        lineNumbers(),
        history(),
        drawSelection(),
        bracketMatching(),
        closeBrackets(),
        autocompletion({ override: [complete], icons: false }),
        EditorState.languageData.of(() => [{ commentTokens: { line: '//' } }]),
        indentUnit.of('  '),
        indentation,
        highlighter,
        marker(setPointed, 'pointed', false),
        marker(setCurrent, 'now', true),
        hoverTooltip((view, position) => this.hover(view, position)),
        keymap.of([
          { key: 'Mod-/', run: toggleComment },
          { key: 'Shift-Alt-f', run: run(options.format), preventDefault: true },
          { key: 'F8', run: run(() => this.toggleBreakpoint()) },
          ...closeBracketsKeymap,
          ...completionKeymap,
          ...defaultKeymap,
          ...historyKeymap,
          indentWithTab,
        ]),
        EditorView.contentAttributes.of({ 'aria-label': 'Program text' }),
        EditorView.updateListener.of((update) => this.updated(update)),
      ],
    });
  }

  private updated({ docChanged, startState, state }: ViewUpdate): void {
    if (this.isLoading) return;
    if (docChanged) this.options.onEdit();
    if (state.field(breakpoints) !== startState.field(breakpoints)) this.options.onBreakpoints();
    if (this.lineOf(state) !== this.lineOf(startState)) this.options.onLine(this.line);
  }

  private hover(view: EditorView, position: number) {
    const token = lex(view.state.doc.toString()).tokens.find(
      ({ type, span }) => type === 'name' && span.start <= position && position < span.end,
    );
    const content = token && this.options.explain(token.text);
    if (!content) return null;
    const { start, end } = token.span;
    return { pos: start, end, above: true, create: () => ({ dom: content }) };
  }

  private lineOf(state: EditorState): number {
    return state.doc.lineAt(state.selection.main.head).number;
  }

  /** The line of the cursor. */
  get line(): number {
    return this.lineOf(this.view.state);
  }

  get text(): string {
    return this.view.state.doc.toString();
  }

  /** Opens another program: without breakpoints, and undo does not bring the old one back. */
  load(text: string): void {
    this.isLoading = true;
    this.view.setState(this.newState(text));
    this.isLoading = false;
    this.view.scrollDOM.scrollTop = 0;
  }

  apply(edits: Edit[]): void {
    const changes = edits.map(({ start, end, insert }) => ({ from: start, to: end, insert }));
    this.view.dispatch({ changes });
  }

  /** 1-based line numbers with a breakpoint. */
  get breakpointLines(): number[] {
    const { state } = this.view;
    return [...state.field(breakpoints)].map((position) => state.doc.lineAt(position).number);
  }

  private toggleBreakpoint(): void {
    const { doc } = this.view.state;
    this.view.dispatch({ effects: toggleBreakpoint.of(doc.line(this.line).from) });
  }

  /** Underlines errors. */
  showProblems(problems: Diagnostic[]): void {
    const { length } = this.view.state.doc;
    const marks = problems.map(({ span, message, hint }): LintDiagnostic => {
      const from = Math.min(span.start, length);
      const to = Math.min(span.end, length);
      return { from, to, severity: 'error', message: hint ? `${message}\n${hint}` : message };
    });
    this.view.dispatch(setDiagnostics(this.view.state, marks));
  }

  /** Marks the code that runs next. */
  showCurrent(span: Span | null): void {
    this.view.dispatch({ effects: setCurrent.of(span) });
    if (span) this.revealPosition(span.start);
  }

  /** Marks the code that belongs to what the mouse is on elsewhere. */
  point(span: Span | null): void {
    this.view.dispatch({ effects: setPointed.of(span) });
  }

  /** Puts the cursor somewhere. */
  goTo(offset: number): void {
    this.view.dispatch({ selection: { anchor: offset } });
    this.revealPosition(offset);
    this.view.focus();
  }

  private revealPosition(offset: number): void {
    // Right after a program is opened, the editor does not know its size yet.
    this.view.requestMeasure({
      read: (view) => view.lineBlockAt(offset),
      write: ({ top, height }, view) => reveal(view.scrollDOM, top, height),
    });
  }
}
