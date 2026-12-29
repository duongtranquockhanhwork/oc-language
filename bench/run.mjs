// Compares the VM with the tree-walking interpreter, and with CPython if it is installed.
// Each number is the median of several runs in one process, after a warm-up run.
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { fileURLToPath } from 'node:url';
import { runTree } from '../dist/lang/treewalk.js';
import { VM } from '../dist/lang/vm.js';

const RUNS = 7;
const folder = new URL('./programs/', import.meta.url);

function median(measure) {
  measure();
  const times = Array.from({ length: RUNS }, measure).sort((a, b) => a - b);
  return times[(RUNS - 1) / 2];
}

const TIMER = `
import contextlib, io, statistics, sys, time
code = compile(open(sys.argv[1]).read(), sys.argv[1], "exec")
def measure():
    start = time.perf_counter()
    with contextlib.redirect_stdout(io.StringIO()):
        exec(code, {})
    return (time.perf_counter() - start) * 1000
measure()
print(statistics.median(measure() for _ in range(${RUNS})))
`;

function python(file) {
  for (const command of ['python3', 'python']) {
    const { status, stdout } = spawnSync(command, ['-c', TIMER, file], { encoding: 'utf8' });
    if (status === 0) return Number(stdout);
  }
  return null;
}

console.log(`Node ${process.version}, ${cpus()[0].model}\n`);
const rows = {};
for (const file of readdirSync(folder).filter((name) => name.endsWith('.oc'))) {
  const text = readFileSync(new URL(file, folder), 'utf8');
  let output = '';
  let steps = 0;
  const vm = median(() => {
    output = '';
    const machine = new VM({
      write: (chunk) => {
        output += chunk;
      },
    });
    machine.load(text);
    const start = performance.now();
    while (machine.run() === 'ready');
    steps = machine.steps;
    return performance.now() - start;
  });
  const tree = median(() => {
    const start = performance.now();
    const result = runTree(text);
    if (result.output !== output) throw new Error(`${file}: the interpreters disagree`);
    return performance.now() - start;
  });
  const cpython = python(fileURLToPath(new URL(file.replace('.oc', '.py'), folder)));
  rows[file.replace('.oc', '')] = {
    'VM (ms)': Number(vm.toFixed(1)),
    'tree walker (ms)': Number(tree.toFixed(1)),
    'CPython (ms)': cpython === null ? 'not installed' : Number(cpython.toFixed(1)),
    'VM instructions': steps,
    'million per second': Math.round(steps / vm / 1000),
  };
}
console.table(rows);
