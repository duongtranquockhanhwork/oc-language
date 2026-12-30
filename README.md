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
npm run dev                                      # the playground, at http://localhost:5173
npm run oc -- examples/9-guess.oc                # run a file
npm run oc                                       # interactive session, with Tab completion
npm run oc -- format examples/9-guess.oc         # tidy up indentation and spaces
npm run oc -- bytecode examples/2-closures.oc    # what the compiler made of it
npm run oc -- help sort_by                       # what a function does
```

`npm run build` writes the playground to `dist-web/`, a static site that any web host can serve, and the
command-line tool to `dist/`. To publish the playground on GitHub Pages, choose "GitHub Actions" as the
source under Settings > Pages. From then on, every push to `main` that passes the checks is published.

### The playground

- **The snail is the timeline.** Drag it to any moment of the run. The hills it walks over are the
  function calls: the deeper the calls, the higher the hill, so recursion is visible at a glance.
- Step into, over and out of functions, or let the program play by itself. Breakpoints work for both.
- The program is shown as tokens, as a syntax tree and as bytecode. Pointing at any part of these marks
  the piece of source it came from.
- `input()` asks in the output panel. After going back, the answers are remembered.
- The editor completes names, explains functions, shows the value of a variable under the mouse, and
  formats the program.
- Every example keeps your changes separately, and a program can be shared as a link. It is packed
  into the address itself, so no server stores it.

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
let size = if count < 10 { "small" } else { "big" }

// Loops
for i in 0..3 { print(i) }
for key, value in user { print(key, value) }
while count > 0 { count -= 1 }

// Functions are values, and closures capture variables
fn twice(f) { return fn(x) => f(f(x)) }
print(map([1, 2, 3], twice(fn(x) => x * 10)))

// Errors can be caught. `fail` raises one, with any value.
try {
  fail("no more tea")
} catch error {
  print("line ${error.line}: ${error.message}")
}
```

A line break ends a statement. The [built-in functions](docs/functions.md) are also listed at the bottom
of the playground.

Errors say where, why, and often what to do:

```
name error: 'cuont' is not defined
 --> demo.oc:2:7
  |
2 | print(cuont)
  |       ^^^^^
  = hint: did you mean 'count'?
```

The parser recovers after an error, so a file with several mistakes gets one message for each. Habits from
other languages, such as `&&`, `var` or `'text'`, get a hint with the spelling to use here.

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
| `src/lang/bytecode.ts`           | the 46 instructions, each documented by its effect on the stack           |
| `src/lang/vm.ts`                 | the interpreter loop, call frames and captured variables                  |
| `src/lang/debugger.ts`           | stepping, breakpoints, moving through time                                |
| `src/lang/checkpoints.ts`        | saved states of the machine, which make going back fast                   |
| `src/lang/format.ts`             | the formatter, which only changes the space between tokens                |
| `src/lang/prelude.ts`            | `map`, `filter`, `sort_by` and others, written in Ốc itself               |
| `src/lang/treewalk.ts`           | a second, simpler implementation used to test the first                   |
| `src/cli`, `web`                 | command-line tool and playground                                          |

### Design decisions

**A stack machine instead of walking the tree.** The bytecode is about 3 to 4 times faster here, and it makes
stepping simple: a program's whole state is an array, a list of frames and a few numbers, so the machine
can stop after any instruction. With a recursive tree walker, that state is spread over the host's own call stack.

**One `run(limit)` for everything.** The command line, the playground and the debugger call the same loop.
An endless loop cannot freeze the page, because the page runs the program in slices of about 12 ms and
gets control back in between. Built-ins that touch a lot of data count as more work and end the slice sooner.

**Going back means running again, from a saved state.** The debugger does not record what each
instruction changed. The random seed, the clock readings and the typed input are kept, so a program does
exactly the same every time. "One step back from step 5,000" is "put back the last saved state and run to
step 4,999". States are saved every 50,000 instructions. When there are more than 64, every second one is
dropped and the distance doubles, so memory stays limited, and a step back costs about a 30th of the
run at most: 4 to 20 ms after 60 million instructions. Copying a state has to keep the connections in it,
such as two variables that hold the same array, or closures that share a variable.

**Closures capture variables, not values.** While a function is running, its captured variables stay on
the stack, and closures point at them. When the variable goes out of scope, its value moves into an object
that those closures share. Variables that are never captured cost nothing extra.

**Errors are values on the way to a handler.** `try` notes the height of the stack and the number of
active calls. When anything fails, inside however many calls, the machine cuts both back to that point,
closes captured variables on the way, and goes on at `catch`.

**Callbacks do not re-enter the machine.** If `map` were written in TypeScript, it would have to start a
second interpreter loop for each callback, and nothing inside could be paused. Written in Ốc, a callback
is an ordinary call.

**Strictness.** `1 + "a"`, `if 0` and reading a missing key are errors. A program fails at the mistake
instead of carrying on with a strange value.

## Testing

Two implementations of the same language check each other. A generator writes random programs with
closures, shadowing, recursion, nested loops, `try`, `break` and `continue`, and a few deliberate type errors. The
VM and the tree walker must produce the same output, the same result and, when a program fails,
the same message, position and call trace. `npm test` runs 1,000 programs. A longer run:

```sh
PROGRAMS=30000 SEED=5000 npx vitest run test/differential.test.ts
```

On Windows PowerShell, set `$env:PROGRAMS=30000` first.

The two share the parser and the functions behind operators and built-ins, so this cannot find
mistakes there. Those are covered by tables of expressions with expected results, and every example in the
function reference is run as a test.

The random programs have two more uses. The debugger steps through them, jumps to random moments with
saved states only a few instructions apart, and must find everything as it was the first time. The formatter
gets them with their spacing scrambled, and must keep their meaning and always give the same result.

`npm run test:e2e` drives the built playground in Chromium, once at desktop size and once as a phone. It
needs the browser first: `npx playwright install chromium`.

## Speed

Median of 7 runs, `npm run bench`, Node 22.24 on one 2.1 GHz Xeon core of a cloud machine:

| Program                         |     VM | Tree walker | CPython 3.13 |
| ------------------------------- | -----: | ----------: | -----------: |
| `fib(27)`: calls                |  45 ms |      202 ms |        20 ms |
| sieve to 500,000: loops, arrays | 129 ms |      406 ms |        54 ms |
| 200,000 closure calls           |  24 ms |       69 ms |        11 ms |

That is 130 to 170 million instructions per second, and still 2.1 to 2.4 times slower than CPython, an
interpreter written in C.

## Limitations

- No modules, classes or file access.
- All numbers are 64-bit floating point, so `0.1 + 0.2` is `0.30000000000000004`.
- Strings are indexed by UTF-16 unit: `len("🐌")` is 2. Vietnamese letters count as 1 in their usual, composed form.
- `==` on arrays and maps asks whether they are the same object. `equal(a, b)` compares what is in them.
- One string or array has a size limit, but the total memory of a program does not. The playground pauses
  a program that holds more than a few million values.
- The formatter does not break long lines.
- The playground is tested in Chromium only.
- Memory is managed by JavaScript's garbage collector; the VM has none of its own.

## License

[MIT](LICENSE)
