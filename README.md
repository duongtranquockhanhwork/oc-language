# Ốc

Ốc ("snail" in Vietnamese) is a small programming language with a playground that shows it running:
the current line, the bytecode, the stack and the variables, one step at a time, **forwards and backwards**.

The lexer, parser, compiler and virtual machine are written by hand in TypeScript, with no parser
generator and no runtime dependencies. The same code runs in the browser and on the command line.

<!-- Put a screenshot of the playground here: save it as docs/playground.png, then use
![The playground, paused inside a recursive function](docs/playground.png) -->

```
fn counter(step) {
  let n = 0
  return fn() {
    n += step
    return n
  }
}

let next = counter(10)
next()
print("The second call returns ${next()}")
```

## Try it

Node.js 22.12 or newer is the only requirement, on Windows, macOS or Linux.

```sh
npm install
npm run dev                            # the playground, at http://localhost:5173
npm run oc -- examples/5-queens.oc     # run a file
npm run oc                             # interactive session
npm run oc -- bytecode examples/2-closures.oc
npm test
```

`npm run build` writes the playground to `dist-web/`, a static site that any web host can serve, and the
command-line tool to `dist/`. To publish on GitHub Pages, choose "GitHub Actions" as the source under
Settings > Pages, then start the CI workflow by hand from the Actions tab.

## The language

```
// Variables. Names can use any letters: let tuổi = 20
let count = 1
count += 1

// Numbers, strings, booleans and nil. Text can contain expressions.
print("${count} plus ${count} is ${count + count}")

// Arrays and maps
let list = [3, 1, 2]
push(list, 4)
let user = {name: "An", "phone number": 5}
user.name = "Bình"
print(list[0], user.name, get(user, "email", "no email"))

// Conditions must be true or false. There are no other "truthy" values.
if len(list) > 3 and not has(user, "age") { print("yes") } else { print("no") }

// Loops
for i in 0..3 { print(i) }
for key, value in user { print(key, value) }
while count > 0 { count -= 1 }

// Functions are values, and closures capture variables
fn twice(f) { return fn(x) => f(f(x)) }
print(map([1, 2, 3], twice(fn(x) => x * 10)))
```

A line break ends a statement. Everything built in is listed at the bottom of the playground.

Errors say where, why, and often what to do:

```
name error: 'cuont' is not defined
 --> demo.oc:2:7
  |
2 | print(cuont)
  |       ^^^^^
  = hint: did you mean 'count'?
```

The parser recovers after an error, so all syntax errors in a file are reported at once.

## How it works

```mermaid
flowchart LR
    S[source text] --> L[lexer]
    L -->|tokens| P[parser]
    P -->|syntax tree| C[compiler]
    C -->|bytecode| V[virtual machine]
    P -->|syntax tree| T[tree-walking interpreter]
    V <-->|run n instructions| D[debugger]
    D --> G[playground]
    T -.->|"must agree (tests)"| V
```

| Path                             | Contents                                                                  |
| -------------------------------- | ------------------------------------------------------------------------- |
| `src/lang/lexer.ts`, `parser.ts` | text to tokens to syntax tree; precedence climbing for operators          |
| `src/lang/compiler.ts`           | resolves names, folds constants, emits bytecode in one pass over the tree |
| `src/lang/bytecode.ts`           | the 44 instructions, each documented by its effect on the stack           |
| `src/lang/vm.ts`                 | the interpreter loop, call frames and captured variables                  |
| `src/lang/debugger.ts`           | stepping, breakpoints, moving through time                                |
| `src/lang/prelude.ts`            | `map`, `filter`, `sort_by` and others, written in Ốc itself               |
| `src/lang/treewalk.ts`           | a second, simpler implementation used to test the first                   |
| `src/cli`, `web`                 | command-line tool and playground                                          |

### Design decisions

**A stack machine instead of walking the tree.** The bytecode is 3 to 5 times faster here, and it makes
stepping simple: a program's whole state is an array, a list of frames and a few numbers, so the machine
can stop after any instruction. With a recursive tree walker, that state is spread over the host's own call stack.

**One `run(limit)` for everything.** The command line, the playground and the debugger call the same loop.
An endless loop cannot freeze the page, because the page runs the program in slices of about 12 ms and
gets control back in between. Built-ins that touch a lot of data count as more work and end the slice sooner.

**Going back means running again.** The debugger does not record history. The random seed and the
clock readings are fixed per run, so "one step back from step 5,000" is "start over and run 4,999 steps".
This needs no extra memory and no undo code per instruction. The price is time: a step back late in
a long run takes as long as the run did.

**Closures capture variables, not values.** While a function is running, its captured variables stay on
the stack, and closures point at them. When the variable goes out of scope, its value moves into an object
that those closures share. Variables that are never captured cost nothing extra.

**Callbacks do not re-enter the machine.** If `map` were written in TypeScript, it would have to start a
second interpreter loop for each callback, and nothing inside could be paused. Written in Ốc, a callback
is an ordinary call.

**Strictness.** `1 + "a"`, `if 0` and reading a missing key are errors. A program fails at the mistake
instead of carrying on with a strange value.

## Testing

Two implementations of the same language check each other. A generator writes random programs with
closures, shadowing, recursion, nested loops, `break` and `continue`, and a few deliberate type errors. The
VM and the tree walker must produce the same output, the same result and, when a program fails,
the same message, position and call trace. `npm test` runs 1,000 programs. A longer run:

```sh
PROGRAMS=30000 SEED=5000 npx vitest run test/differential.test.ts
```

On Windows PowerShell, set `$env:PROGRAMS=30000` first.

The two share the parser and the functions behind operators and built-ins, so this cannot find
mistakes there. Those are covered by tables of expressions with expected results. Another test steps a
program to its end, then back to its start, and checks that every moment looks the same both ways.

## Speed

Median of 7 runs, `npm run bench`, Node 22.24 on one 2.6 GHz Xeon core of a cloud machine:

| Program                         |     VM | Tree walker | CPython 3.13 |
| ------------------------------- | -----: | ----------: | -----------: |
| `fib(27)`: calls                |  49 ms |      246 ms |        27 ms |
| sieve to 500,000: loops, arrays | 176 ms |      541 ms | 78 to 153 ms |
| 200,000 closure calls           |  29 ms |      103 ms |        13 ms |

That is 100 to 140 million instructions per second, and still 1.2 to 2.3 times slower than CPython, an
interpreter written in C. CPython's time for the sieve varied between two runs of the benchmark, so both are given.
Replacing named instruction constants with plain numbers at build time made the VM about 1.8 times
faster. The playground's bundler does not do that, so programs may run slower there.

## Limitations

- No modules, classes, exceptions or file access. A runtime error ends the program.
- All numbers are 64-bit floating point, so `0.1 + 0.2` is `0.30000000000000004`.
- Strings are indexed by UTF-16 unit: `len("🐌")` is 2. Vietnamese letters count as 1 in their usual, composed form.
- `==` on arrays and maps asks whether they are the same object, not whether they look alike.
- One string or array has a size limit, but the total memory of a program does not.
- Memory is managed by JavaScript's garbage collector; the VM has none of its own.

## License

[MIT](LICENSE)
