/** Half-open range of character offsets into the source text. */
export interface Span {
  start: number;
  end: number;
}

export interface Position {
  line: number;
  column: number;
}

export interface TraceEntry {
  fn: string;
  /** Where in the source this call had got to, or null inside the standard library. */
  offset: number | null;
}

/** Turns character offsets into 1-based lines and columns. */
export class Source {
  readonly name: string;
  readonly text: string;
  private readonly lineStarts: number[] = [0];

  constructor(text: string, name = 'main.oc') {
    this.text = text;
    this.name = name;
    for (let i = 0; i < text.length; i++) {
      if (text[i] === '\n') this.lineStarts.push(i + 1);
    }
  }

  position(offset: number): Position {
    let low = 0;
    let high = this.lineStarts.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (this.lineStarts[middle]! <= offset) low = middle;
      else high = middle - 1;
    }
    return { line: low + 1, column: offset - this.lineStarts[low]! + 1 };
  }

  lineText(line: number): string {
    const start = this.lineStarts[line - 1] ?? this.text.length;
    const end = this.lineStarts[line] ?? this.text.length + 1;
    return this.text.slice(start, end - 1).replace(/\r$/, '');
  }
}

/** A problem in the user's program, tied to a place in its source. */
export interface Diagnostic {
  kind: 'syntax' | 'name' | 'runtime';
  message: string;
  span: Span;
  hint?: string | undefined;
  /** Calls that led to a runtime error, innermost first. */
  trace?: TraceEntry[];
  /** The program stopped too early, so more text may still complete it. */
  unfinished?: boolean;
}

/** Thrown when a program cannot be compiled. Carries every problem found, not only the first. */
export class CompileError extends Error {
  readonly diagnostics: Diagnostic[];

  constructor(diagnostics: Diagnostic[]) {
    super(diagnostics.map((d) => d.message).join('\n'));
    this.diagnostics = diagnostics;
  }
}

/**
 * Builds the report for an error raised while running. `calls` lists the active calls, outermost
 * first. An error inside the standard library is shown where the user's code called it.
 */
export function runtimeError(
  fault: { message: string; hint: string | undefined },
  calls: { name: string | null; isPrelude: boolean; span: Span }[],
): Diagnostic {
  const inside = calls.at(-1)!;
  const message = inside.isPrelude ? `${fault.message} (in ${inside.name})` : fault.message;
  const { span } = calls.findLast((call) => !call.isPrelude)!;
  const trace = calls.toReversed().map((call) => ({
    fn: call.name ?? 'fn',
    offset: call.isPrelude ? null : call.span.start,
  }));
  return { kind: 'runtime', message, hint: fault.hint, span, trace };
}

/** Prints a diagnostic with the offending line underlined. */
export function renderDiagnostic(diagnostic: Diagnostic, source: Source): string {
  const { line, column } = source.position(diagnostic.span.start);
  const text = source.lineText(line);
  const gutter = ' '.repeat(String(line).length);
  // Tabs are kept so that the marker lines up whatever the tab width is.
  const indent = text.slice(0, column - 1).replace(/[^\t]/g, ' ');
  const width = Math.max(
    1,
    Math.min(diagnostic.span.end - diagnostic.span.start, text.length - column + 1),
  );
  const lines = [
    `${diagnostic.kind} error: ${diagnostic.message}`,
    `${gutter}--> ${source.name}:${line}:${column}`,
    `${gutter} |`,
    `${line} | ${text}`,
    `${gutter} | ${indent}${'^'.repeat(width)}`,
  ];
  if (diagnostic.hint) lines.push(`${gutter} = hint: ${diagnostic.hint}`);
  const trace = diagnostic.trace ?? [];
  if (trace.length > 1) {
    const shown = trace.length > 10 ? [...trace.slice(0, 6), null, ...trace.slice(-3)] : trace;
    for (const entry of shown) {
      if (!entry) lines.push(`${gutter}   ... ${trace.length - 9} more calls ...`);
      else if (entry.offset === null) lines.push(`${gutter}   in ${entry.fn} (standard library)`);
      else lines.push(`${gutter}   in ${entry.fn}, line ${source.position(entry.offset).line}`);
    }
  }
  return lines.join('\n');
}

/** The closest known name, if it is close enough to be a likely typo. */
export function closestName(name: string, candidates: Iterable<string>): string | undefined {
  let best: string | undefined;
  let bestDistance = name.length <= 3 ? 2 : 3;
  for (const candidate of candidates) {
    const distance = editDistance(name, candidate);
    if (distance < bestDistance) {
      best = candidate;
      bestDistance = distance;
    }
  }
  return best;
}

/** Edit distance where swapping two neighbouring letters counts as one edit. */
function editDistance(a: string, b: string): number {
  let beforePrevious: number[] = [];
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let distance = Math.min(previous[j]! + 1, row[j - 1]! + 1, previous[j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        distance = Math.min(distance, beforePrevious[j - 2]! + 1);
      }
      row.push(distance);
    }
    beforePrevious = previous;
    previous = row;
  }
  return previous[b.length]!;
}
