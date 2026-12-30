import '@fontsource/be-vietnam-pro/400.css';
import '@fontsource/be-vietnam-pro/600.css';
import '@fontsource/be-vietnam-pro/700.css';
import '@fontsource-variable/jetbrains-mono';
import './style.css';
import { findDoc } from '../../src/lang/docs.ts';
import { formatEdits } from '../../src/lang/format.ts';
import { CompileError, type Diagnostic, Source } from '../../src/lang/source.ts';
import { CodeView } from './code-view.ts';
import { byId, element, setIcon, storage, Tabs } from './dom.ts';
import { Editor } from './editor.ts';
import { describeDoc, renderGuide } from './guide.ts';
import { MemoryView, shortText } from './memory.ts';
import { OutputView } from './output.ts';
import { Programs } from './programs.ts';
import { Runner } from './runner.ts';
import { decodeProgram, encodeProgram } from './share.ts';
import { Timeline } from './timeline.ts';

/** How long typing has to pause before the program is compiled again. */
const COMPILE_DELAY_MS = 250;
const DAMAGED_LINK = 'The program in this link is damaged, so it was not opened.';

const button = (id: string) => byId<HTMLButtonElement>(id);
const picker = byId<HTMLSelectElement>('program');

const programs = new Programs();
const runner = new Runner(() => render());
const editor = new Editor(byId('editor'), {
  onEdit: () => {
    leaveSharedLink();
    programs.save(editor.text);
    renderPicker();
    runner.close();
    clearTimeout(compileTimer);
    compileTimer = window.setTimeout(compileNow, COMPILE_DELAY_MS);
  },
  onBreakpoints: () => runner.setBreakpoints(editor.breakpointLines),
  onLine: (line) => codeView.showLine(line),
  explain: explainName,
  format: formatProgram,
});
const codeView = new CodeView((span) => editor.point(span));
const memoryView = new MemoryView();
const outputView = new OutputView({
  onLine: (line) => runner.type(line),
  goTo: (offset) => editor.goTo(offset),
});
const timeline = new Timeline((step) => runner.move((debug) => debug.seek(step)));
const panelTabs = new Tabs(
  byId('panel-tabs'),
  { output: 'Output', code: 'Bytecode', stack: 'Stack', variables: 'Variables' },
  (id) => {
    document.querySelector('main')!.dataset.tab = id;
  },
);

/** Set while the text has changed and is not compiled yet. */
let compileTimer = 0;
let syntaxProblems: Diagnostic[] = [];

function compileNow(): void {
  clearTimeout(compileTimer);
  compileTimer = 0;
  syntaxProblems = runner.open(editor.text);
  editor.showProblems(syntaxProblems);
  codeView.open(runner.debug);
  codeView.showLine(editor.line);
  byId('problems').replaceChildren();
  render();
}

/** Does something with the program as it is now in the editor, or shows why it does not compile. */
function withProgram(action: () => void): void {
  if (compileTimer) compileNow();
  if (runner.debug) return action();
  runner.note = 'The program was not started.';
  render();
  outputView.renderProblems(syntaxProblems, new Source(editor.text));
  panelTabs.select('output');
}

// Drawing

let shownError: Diagnostic | null = null;

function render(): void {
  const { debug, activity, started } = runner;
  document.body.dataset.activity = activity;
  byId('status').textContent = activity === 'running' ? 'Running…' : runner.note;
  timeline.render(runner);
  outputView.render(debug);
  renderControls();
  if (activity === 'running') return;

  const isPlaced = debug !== null && started;
  editor.showCurrent(isPlaced ? debug.span : null);
  const error = debug?.machine.error ?? null;
  if (error !== shownError) {
    editor.showProblems(error ? [error] : syntaxProblems);
    if (debug) outputView.renderProblems(error ? [error] : [], debug.source);
    shownError = error;
  }
  if (error || debug?.waitingFor != null || (debug?.finished && debug.output)) {
    if (started) panelTabs.select('output');
  }
  if (debug && started) {
    codeView.render();
    memoryView.render(debug);
  } else memoryView.clear('Run or step through the program to fill this in.');
}

function renderControls(): void {
  const { debug, activity } = runner;
  const steps = debug?.steps ?? 0;
  const isRunning = activity === 'running';
  const isPlaying = activity === 'playing';
  const isOver = debug?.finished ?? false;
  const isWaiting = debug?.waitingFor != null;
  const isUnderWay = steps > 0 && !isOver;

  setIcon(button('run'), isRunning ? 'stop' : 'run');
  const label = isRunning ? 'Stop' : isUnderWay ? 'Continue' : isOver ? 'Run again' : 'Run';
  button('run').querySelector('span')!.textContent = label;
  button('run').disabled = isWaiting;
  setIcon(button('play'), isPlaying ? 'pause' : 'play');
  button('play').querySelector('span')!.textContent = isPlaying ? 'Pause' : 'Play';
  button('play').disabled = isRunning || isWaiting;
  for (const id of ['step', 'over', 'step-one']) {
    button(id).disabled = isRunning || isOver || isWaiting;
  }
  button('out').disabled = isRunning || isOver || isWaiting || (debug?.machine.depth ?? 0) < 2;
  for (const id of ['back', 'back-one', 'restart']) button(id).disabled = isRunning || steps === 0;
}

function renderPicker(): void {
  picker.replaceChildren(
    ...programs.list.map(({ id, title }) => {
      const option = element('option', '', title);
      option.value = id;
      return option;
    }),
  );
  picker.value = programs.current;
  button('reset').hidden = !programs.canReset;
}

/** The box that appears when the mouse rests on a name. */
function explainName(name: string): HTMLElement | null {
  const { debug } = runner;
  if (debug && runner.started && runner.activity !== 'running') {
    const variables = [...debug.locals().reverse(), ...debug.captured(), ...debug.globals()];
    const found = variables.find((variable) => variable.name === name);
    if (found) {
      return element('div', 'value', element('code', '', `${name} = ${shortText(found.value)}`));
    }
  }
  const doc = findDoc(name);
  return doc ? describeDoc(doc) : null;
}

// Programs

/** Puts the current program in the editor. */
function openProgram(): void {
  renderPicker();
  editor.load(programs.text);
  runner.setBreakpoints([]);
  compileNow();
}

function formatProgram(): void {
  try {
    editor.apply(formatEdits(editor.text));
  } catch (error) {
    if (!(error instanceof CompileError)) throw error;
    withProgram(() => {});
  }
}

/** Without this, reloading the page would bring the linked program back over the newer one. */
function leaveSharedLink(): void {
  if (location.hash.startsWith('#code=')) {
    history.replaceState(null, '', location.pathname + location.search);
  }
}

async function share(): Promise<void> {
  const url = new URL(location.href);
  url.hash = `code=${await encodeProgram(editor.text)}`;
  const label = button('share').querySelector('span')!;
  try {
    await navigator.clipboard.writeText(url.href);
    label.textContent = 'Link copied';
  } catch {
    history.replaceState(null, '', url);
    label.textContent = 'Link is in the address bar';
  }
  button('share').classList.add('said');
  setTimeout(() => {
    label.textContent = 'Share';
    button('share').classList.remove('said');
  }, 2500);
}

/** Opens the program in the address, if there is one. */
async function openFromAddress(): Promise<void> {
  const code = /^#code=(.+)$/.exec(location.hash)?.[1];
  if (!code) return;
  const text = await decodeProgram(code);
  if (text === null) {
    runner.note = DAMAGED_LINK;
    return render();
  }
  programs.openShared(text);
  openProgram();
}

/** On a first visit there is something to see: a run that has stopped in the middle of recursion. */
function showSample(): void {
  runner.move((debug) => {
    while (debug.runSlice(10_000));
    runner.reached = debug.steps;
    debug.seek(0);
    const isGoodMoment = () => debug.output.split('\n').length > 4 && debug.machine.depth > 3;
    while (!debug.finished && !isGoodMoment()) debug.step('into');
  });
}

function toggleTheme(): void {
  const { dataset } = document.documentElement;
  const isDark = dataset.theme
    ? dataset.theme === 'dark'
    : matchMedia('(prefers-color-scheme: dark)').matches;
  dataset.theme = isDark ? 'light' : 'dark';
  storage.set('oc-theme', dataset.theme);
}

picker.addEventListener('change', () => {
  leaveSharedLink();
  programs.open(picker.value);
  openProgram();
});
button('reset').addEventListener('click', () => {
  programs.reset();
  openProgram();
});
button('share').addEventListener('click', share);
button('theme').addEventListener('click', toggleTheme);
button('tidy').addEventListener('click', formatProgram);

const actions: Record<string, () => void> = {
  run: () => (runner.activity === 'running' ? runner.stop() : withProgram(() => runner.run())),
  play: () => (runner.activity === 'playing' ? runner.stop() : withProgram(() => runner.play())),
  restart: () => runner.move((debug) => debug.seek(0)),
  back: () => runner.move((debug) => debug.backStatement()),
  step: () => withProgram(() => runner.step('into')),
  over: () => withProgram(() => runner.step('over')),
  out: () => withProgram(() => runner.step('out')),
  'back-one': () => runner.move((debug) => debug.back()),
  'step-one': () => withProgram(() => runner.move((debug) => debug.stepInstruction())),
};
for (const [id, action] of Object.entries(actions)) button(id).addEventListener('click', action);

const speed = byId<HTMLSelectElement>('speed');
speed.addEventListener('change', () => {
  runner.playDelay = Number(speed.value);
});

const shortcuts: Record<string, string> = {
  'Ctrl+Enter': 'run',
  F9: 'back',
  F10: 'step',
  F11: 'over',
  'Shift+F11': 'out',
};
window.addEventListener('keydown', (event) => {
  const modifiers = `${event.ctrlKey || event.metaKey ? 'Ctrl+' : ''}${event.shiftKey ? 'Shift+' : ''}`;
  const id = shortcuts[modifiers + event.key];
  if (!id) return;
  event.preventDefault();
  if (!button(id).disabled) button(id).click();
});
window.addEventListener('hashchange', openFromAddress);

renderGuide();
openProgram();
if (programs.isFirstVisit) showSample();
openFromAddress();
