import type { Debugger } from '../../src/lang/debugger.ts';
import type { Diagnostic, Source } from '../../src/lang/source.ts';
import { byId, element } from './dom.ts';

/** What the program printed, the question it is waiting at, and its errors. */
export class OutputView {
  private readonly text = byId('output');
  private readonly form = byId<HTMLFormElement>('answer');
  private readonly line = byId<HTMLInputElement>('line');
  private readonly goTo: (offset: number) => void;
  private shown = '';

  constructor(options: { onLine: (line: string | null) => void; goTo: (offset: number) => void }) {
    this.goTo = options.goTo;
    this.form.addEventListener('submit', (event) => {
      event.preventDefault();
      options.onLine(this.line.value);
    });
    byId('no-more').addEventListener('click', () => options.onLine(null));
  }

  render(debug: Debugger | null): void {
    const output = debug?.output ?? '';
    // While a program runs this happens for every frame, so only what is new gets added.
    if (output.startsWith(this.shown)) this.text.append(output.slice(this.shown.length));
    else this.text.textContent = output;
    if (output !== this.shown) this.scrollToEnd();
    this.shown = output;

    const question = debug?.waitingFor ?? null;
    const appears = question !== null && this.form.hidden;
    this.form.hidden = question === null;
    byId('question').textContent = question || 'Input:';
    if (appears) {
      this.line.value = '';
      this.line.focus({ preventScroll: true });
      this.scrollToEnd();
    }
  }

  /** Shows errors with their place, their hint and the calls that led to them. */
  renderProblems(problems: Diagnostic[], source: Source): void {
    const nodes = problems.map((problem) => {
      const calls = (problem.trace ?? []).slice(1, 6);
      const more = (problem.trace?.length ?? 0) > 6 ? ' …' : '';
      return element(
        'div',
        'problem',
        element('p', '', this.place(source, problem.span.start), ` ${problem.message}`),
        ...(problem.hint ? [element('p', 'hint', problem.hint)] : []),
        ...(calls.length > 0
          ? [
              element(
                'p',
                'calls',
                'Called from ',
                ...calls.flatMap(({ fn, offset }, i) => [
                  i > 0 ? ', from ' : '',
                  `${fn} `,
                  offset === null ? '(standard library)' : this.place(source, offset),
                ]),
                more,
              ),
            ]
          : []),
      );
    });
    byId('problems').replaceChildren(...nodes);
    if (nodes.length > 0) this.scrollToEnd();
  }

  private place(source: Source, offset: number): HTMLElement {
    const { line } = source.position(offset);
    const button = element('button', 'place', `line ${line}`);
    button.type = 'button';
    button.addEventListener('click', () => this.goTo(offset));
    return button;
  }

  private scrollToEnd(): void {
    const box = this.text.parentElement!;
    box.scrollTop = box.scrollHeight;
  }
}
