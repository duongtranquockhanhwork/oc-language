import '@fontsource/be-vietnam-pro/400.css';
import '@fontsource/be-vietnam-pro/600.css';
import '@fontsource/be-vietnam-pro/700.css';
import '@fontsource-variable/jetbrains-mono';
import './style.css';
import { compile, compilePrelude, GlobalTable } from '../../src/lang/compiler.ts';
import { Debugger } from '../../src/lang/debugger.ts';
import { CompileError, type Diagnostic, Source } from '../../src/lang/source.ts';
import { Editor } from './editor.ts';
import { EXAMPLES } from './examples.ts';
import { byId, element, Panels, renderProblems } from './panels.ts';
import { renderReference } from './reference.ts';
import { decodeProgram, encodeProgram } from './share.ts';

/** Longest time the program may keep the page busy before the browser gets a turn. */
const SLICE_MS = 12;
const SLICE_INSTRUCTIONS = 20_000;
/** After this many instructions, Run stops and asks. */
const PATIENCE = 100_000_000;
const PLAY_INTERVAL_MS = 450;
const DRAFT_KEY = 'oc-draft';
const DAMAGED_LINK = 'The program in this link is damaged, so it was not opened.';

const button = (id: string) => byId<HTMLButtonElement>(id);
const timeline = byId<HTMLInputElement>('timeline');
const exampleSelect = byId<HTMLSelectElement>('example');
const panels = new Panels();

/** Null until the program is started, and again after every edit. */
let debug: Debugger | null = null;
/** The furthest point reached so far, which is where the timeline ends. */
let reached = 0;
let activity: 'idle' | 'running' | 'playing' = 'idle';
let playTimer = 0;
/** Set while the page itself replaces the text, which is not an edit by the user. */
let loadingText = false;

const editor = new Editor(byId('editor'), {
  text: '',
  check: findProblems,
  onEdit: () => {
    discardRun();
    if (loadingText) return;
    exampleSelect.value = '';
    leaveSharedLink();
    save(editor.text);
  },
  onBreakpoints: () => {
    if (debug) syncBreakpoints(debug);
  },
});

function findProblems(text: string): Diagnostic[] {
  const globals = new GlobalTable();
  compilePrelude(globals);
  try {
    compile(text, { globals });
    return [];
  } catch (error) {
    if (error instanceof CompileError) return error.diagnostics;
    throw error;
  }
}

/** The current run, or a new one. Null when the program does not compile. */
function ensureRun(): Debugger | null {
  if (debug) return debug;
  try {
    debug = new Debugger(editor.text);
  } catch (error) {
    if (!(error instanceof CompileError)) throw error;
    renderProblems(error.diagnostics, new Source(editor.text));
    setStatus('The program was not started.');
    return null;
  }
  reached = 0;
  syncBreakpoints(debug);
  return debug;
}

function syncBreakpoints(target: Debugger): void {
  target.setBreakpoints(editor.breakpointLines);
}

function discardRun(): void {
  stopActivity();
  debug = null;
  reached = 0;
  byId('output').textContent = '';
  byId('problem').replaceChildren();
  panels.clear('Run or step through the program to fill this in.');
  setStatus('');
  renderControls();
}

// Drawing

function render(): void {
  if (!debug) return;
  reached = Math.max(reached, debug.steps);
  editor.show(debug.span);
  panels.render(debug);
  const output = byId('output');
  output.textContent = debug.output;
  renderProblems(debug.machine.error ? [debug.machine.error] : [], debug.source);
  const box = output.parentElement!;
  box.scrollTop = box.scrollHeight;
  if (debug.finished && !debug.output && !debug.machine.error)
    setStatus('Finished, with no output.');
  renderControls();
}

function renderControls(): void {
  const steps = debug?.steps ?? 0;
  const running = activity === 'running';
  const finished = debug?.finished ?? false;
  button('run').textContent = running ? 'Stop' : steps > 0 && !finished ? 'Continue' : 'Run';
  button('play').textContent = activity === 'playing' ? 'Pause' : 'Play slowly';
  button('play').disabled = running;
  for (const id of ['step', 'over', 'step-one']) button(id).disabled = running || finished;
  button('out').disabled = running || finished || (debug?.machine.depth ?? 0) < 2;
  for (const id of ['back', 'back-one', 'restart']) button(id).disabled = running || steps === 0;
  timeline.disabled = running || reached === 0;
  timeline.max = String(Math.max(reached, 1));
  timeline.value = String(steps);
  byId('moment').textContent = debug
    ? `${steps.toLocaleString('en')} of ${reached.toLocaleString('en')} steps`
    : 'not started';
}

function setStatus(text: string): void {
  byId('status').textContent = text;
}

// Running

function run(): void {
  if (activity === 'running') {
    stopActivity();
    render();
    return;
  }
  stopActivity();
  if (debug?.finished) debug.seek(0);
  const current = ensureRun();
  if (!current) return;
  activity = 'running';
  setStatus('');
  editor.show(null);
  const patience = current.steps + PATIENCE;

  const slice = () => {
    if (activity !== 'running' || debug !== current) return;
    const deadline = performance.now() + SLICE_MS;
    let goesOn = true;
    while (goesOn && performance.now() < deadline) {
      goesOn = current.runSlice(SLICE_INSTRUCTIONS);
      if (current.outputFull) {
        setStatus('Paused: the program has printed more than this page can show.');
        goesOn = false;
      } else if (current.steps > patience) {
        setStatus(
          'Paused after 100 million steps. If this is not an endless loop, press Continue.',
        );
        goesOn = false;
      }
    }
    reached = Math.max(reached, current.steps);
    if (goesOn) {
      renderControls();
      requestAnimationFrame(slice);
      return;
    }
    activity = 'idle';
    render();
  };
  slice();
}

function play(): void {
  if (activity === 'playing') {
    stopActivity();
    renderControls();
    return;
  }
  if (debug?.finished) debug.seek(0);
  if (!ensureRun()) return;
  activity = 'playing';
  const tick = () => {
    if (activity !== 'playing' || !debug) return;
    debug.step('into');
    if (debug.finished) activity = 'idle';
    else playTimer = window.setTimeout(tick, PLAY_INTERVAL_MS);
    render();
  };
  tick();
}

function stopActivity(): void {
  activity = 'idle';
  clearTimeout(playTimer);
}

/** Moves through the program once, then draws. */
function move(action: (current: Debugger) => void): void {
  if (activity === 'running') return;
  stopActivity();
  const current = ensureRun();
  if (!current) return;
  setStatus('');
  action(current);
  render();
}

// Loading and saving programs

function load(text: string): void {
  loadingText = true;
  editor.text = text;
  loadingText = false;
}

/** Without this, reloading the page would bring the linked program back over the newer one. */
function leaveSharedLink(): void {
  if (location.hash) history.replaceState(null, '', location.pathname + location.search);
}

function save(text: string): void {
  try {
    localStorage.setItem(DRAFT_KEY, text);
  } catch {
    // Storage can be full or switched off. The program still works, it is just not kept.
  }
}

function savedDraft(): string | null {
  try {
    return localStorage.getItem(DRAFT_KEY);
  } catch {
    return null;
  }
}

async function share(): Promise<void> {
  const url = new URL(location.href);
  url.hash = `code=${await encodeProgram(editor.text)}`;
  history.replaceState(null, '', url);
  const label = button('share');
  try {
    await navigator.clipboard.writeText(url.href);
    label.textContent = 'Copied';
  } catch {
    label.textContent = 'Copy it from the address bar';
  }
  setTimeout(() => {
    label.textContent = 'Copy link';
  }, 2500);
}

async function openFromAddress(): Promise<boolean> {
  const code = /^#code=(.+)$/.exec(location.hash)?.[1];
  if (!code) return false;
  const text = await decodeProgram(code);
  if (text === null) {
    setStatus(DAMAGED_LINK);
    return false;
  }
  load(text);
  exampleSelect.value = '';
  return true;
}

async function start(): Promise<void> {
  const own = element('option', '', 'Your program') as HTMLOptionElement;
  own.value = '';
  exampleSelect.append(own);
  EXAMPLES.forEach(({ title }, i) => {
    const option = element('option', '', title) as HTMLOptionElement;
    option.value = String(i);
    exampleSelect.append(option);
  });
  renderReference();
  discardRun();
  if (await openFromAddress()) return;
  const damaged = location.hash.startsWith('#code=');
  const draft = savedDraft();
  if (draft) {
    load(draft);
    exampleSelect.value = '';
  } else openFirstExample();
  if (damaged) setStatus(DAMAGED_LINK);
}

function openFirstExample(): void {
  // Open in the middle of a recursive function, where there is something to see.
  const recursion = EXAMPLES.findIndex(({ title }) => title === 'Recursion');
  exampleSelect.value = String(recursion);
  load(EXAMPLES[recursion]!.text);
  move((current) => {
    while (current.runSlice(SLICE_INSTRUCTIONS));
    reached = current.steps;
    current.seek(0);
    while (!current.finished && current.machine.depth < 5) current.step('into');
  });
}

exampleSelect.addEventListener('change', () => {
  const example = EXAMPLES[Number(exampleSelect.value)];
  const text = exampleSelect.value === '' ? savedDraft() : example?.text;
  if (text == null) return;
  leaveSharedLink();
  load(text);
});
button('run').addEventListener('click', run);
button('play').addEventListener('click', play);
button('share').addEventListener('click', share);
button('restart').addEventListener('click', () => move((d) => d.seek(0)));
button('back').addEventListener('click', () => move((d) => d.backStatement()));
button('step').addEventListener('click', () => move((d) => d.step('into')));
button('over').addEventListener('click', () => move((d) => d.step('over')));
button('out').addEventListener('click', () => move((d) => d.step('out')));
button('back-one').addEventListener('click', () => move((d) => d.back()));
button('step-one').addEventListener('click', () => move((d) => d.stepInstruction()));
timeline.addEventListener('input', () => {
  const target = Number(timeline.value);
  move((d) => d.seek(target));
});
window.addEventListener('hashchange', openFromAddress);
window.addEventListener('keydown', (event) => {
  const id =
    event.ctrlKey && event.key === 'Enter' ? 'run' : { F9: 'back', F10: 'step' }[event.key];
  if (!id) return;
  event.preventDefault();
  button(id).click();
});

start();
