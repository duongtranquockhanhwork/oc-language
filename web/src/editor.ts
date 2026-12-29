import { closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { bracketMatching, indentService, indentUnit } from '@codemirror/language';
import { type Diagnostic as LintDiagnostic, linter } from '@codemirror/lint';
import {
  EditorState,
  type Range,
  RangeSet,
  RangeSetBuilder,
  StateEffect,
  StateField,
} from '@codemirror/state';
import {
  Decoration,
  type DecorationSet,
  drawSelection,
  EditorView,
  GutterMarker,
  gutter,
  keymap,
  lineNumbers,
  ViewPlugin,
  type ViewUpdate,
} from '@codemirror/view';
import { KEYWORDS, lex, type Token } from '../../src/lang/lexer.ts';
import type { Diagnostic, Span } from '../../src/lang/source.ts';

const keywords: ReadonlySet<string> = new Set(KEYWORDS);

function tokenClass(token: Token): string | null {
  if (keywords.has(token.type)) return 'tok-keyword';
  if (token.type === 'number') return 'tok-number';
  if (token.type === 'string' || token.type.startsWith('template')) return 'tok-string';
  return null;
}

/** Colours the text with the language's own lexer, so the two can never disagree. */
function highlight(text: string): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  const mark = (start: number, end: number, name: string) => {
    if (end > start) builder.add(start, end, Decoration.mark({ class: name }));
  };
  let previousEnd = 0;
  for (const token of lex(text).tokens) {
    // The lexer drops comments. They can only be in the gaps between tokens.
    for (const comment of text.slice(previousEnd, token.span.start).matchAll(/\/\/.*/g)) {
      const start = previousEnd + comment.index;
      mark(start, start + comment[0].length, 'tok-comment');
    }
    const name = tokenClass(token);
    if (name) mark(token.span.start, token.span.end, name);
    previousEnd = token.span.end;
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

/** Marks the code that runs next. Any edit removes the mark. */
const currentSpan = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(marks, transaction) {
    for (const effect of transaction.effects) {
      if (!effect.is(setCurrent)) continue;
      if (!effect.value) return Decoration.none;
      const { start, end } = effect.value;
      const line = transaction.state.doc.lineAt(start);
      const ranges: Range<Decoration>[] = [Decoration.line({ class: 'now-line' }).range(line.from)];
      if (end > start) ranges.push(Decoration.mark({ class: 'now-span' }).range(start, end));
      return Decoration.set(ranges);
    }
    return transaction.docChanged ? Decoration.none : marks;
  },
  provide: (field) => EditorView.decorations.from(field),
});

const toggleBreakpoint = StateEffect.define<number>();
const breakpointMarker = new (class extends GutterMarker {
  override toDOM() {
    const dot = document.createElement('span');
    dot.className = 'breakpoint';
    dot.textContent = '●';
    return dot;
  }
})();

const breakpoints = StateField.define<RangeSet<GutterMarker>>({
  create: () => RangeSet.empty,
  update(set, transaction) {
    let next = set.map(transaction.changes);
    for (const effect of transaction.effects) {
      if (!effect.is(toggleBreakpoint)) continue;
      const position = effect.value;
      let found = false;
      next.between(position, position, () => {
        found = true;
      });
      next = next.update(
        found
          ? { filter: (from) => from !== position }
          : { add: [breakpointMarker.range(position)] },
      );
    }
    return next;
  },
});

const indentation = indentService.of((context, position) => {
  const line = context.state.doc.lineAt(position);
  const before = line.text.slice(0, position - line.from);
  const indent = /^ */.exec(line.text)![0].length;
  return /[{[(]\s*$/.test(before) ? indent + 2 : indent;
});

export interface EditorOptions {
  text: string;
  check: (text: string) => Diagnostic[];
  onEdit: () => void;
  onBreakpoints: () => void;
}

export class Editor {
  private readonly view: EditorView;

  constructor(parent: HTMLElement, options: EditorOptions) {
    const lint = linter(
      (view): LintDiagnostic[] =>
        options.check(view.state.doc.toString()).map(({ span, message, hint }) => ({
          from: Math.min(span.start, view.state.doc.length),
          to: Math.min(span.end, view.state.doc.length),
          severity: 'error',
          message: hint ? `${message}\n${hint}` : message,
        })),
      { delay: 300 },
    );
    this.view = new EditorView({
      parent,
      state: EditorState.create({
        doc: options.text,
        extensions: [
          breakpoints,
          gutter({
            class: 'cm-breakpoints',
            renderEmptyElements: true,
            markers: (view) => view.state.field(breakpoints),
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
          indentUnit.of('  '),
          indentation,
          highlighter,
          currentSpan,
          lint,
          keymap.of([...closeBracketsKeymap, ...defaultKeymap, ...historyKeymap, indentWithTab]),
          EditorView.contentAttributes.of({ 'aria-label': 'Program text' }),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) options.onEdit();
            const before = update.startState.field(breakpoints);
            if (update.state.field(breakpoints) !== before) options.onBreakpoints();
          }),
        ],
      }),
    });
  }

  get text(): string {
    return this.view.state.doc.toString();
  }

  set text(text: string) {
    this.view.dispatch({ changes: { from: 0, to: this.view.state.doc.length, insert: text } });
    this.view.scrollDOM.scrollTop = 0;
  }

  /** 1-based line numbers with a breakpoint. */
  get breakpointLines(): number[] {
    const lines: number[] = [];
    const { doc } = this.view.state;
    this.view.state.field(breakpoints).between(0, doc.length, (from) => {
      lines.push(doc.lineAt(from).number);
    });
    return lines;
  }

  show(span: Span | null): void {
    const effects: StateEffect<unknown>[] = [setCurrent.of(span)];
    this.view.dispatch({ effects });
    if (!span) return;
    // Scrolls the editor only. scrollIntoView would also move the page on small screens.
    const block = this.view.lineBlockAt(span.start);
    const { scrollTop, clientHeight } = this.view.scrollDOM;
    if (block.top < scrollTop || block.bottom > scrollTop + clientHeight) {
      this.view.scrollDOM.scrollTop = block.top - clientHeight / 3;
    }
  }
}
