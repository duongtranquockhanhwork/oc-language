import { storage } from './dom.ts';
import { EXAMPLES } from './examples.ts';

const OWN = 'own';
const SHARED = 'link';
const FIRST = '3-recursion';
const STARTER = `// Your program

let name = input("What is your name? ")
print("Hello, \${name}!")
`;

export interface ProgramInfo {
  id: string;
  title: string;
}

/**
 * The programs in the list: the user's own, one that came with a link, and the examples. Changes to
 * each are kept in this browser separately, so that trying out an example never costs any work.
 */
export class Programs {
  /** The one in the editor. */
  current: string;
  /** What the link that was opened last contained. */
  private linked = '';

  constructor() {
    this.moveOldDraft();
    const last = storage.get('oc-open');
    this.current = last !== null && this.original(last) !== undefined ? last : FIRST;
    if (last === SHARED && !storage.get(key(SHARED))) this.current = FIRST;
  }

  /** Nothing was chosen or changed yet, so the first example is still as it was. */
  get isFirstVisit(): boolean {
    return storage.get('oc-open') === null && !this.isChanged(this.current);
  }

  get list(): ProgramInfo[] {
    const examples = EXAMPLES.map(({ id, title }) => {
      return { id, title: this.isChanged(id) ? `${title} (changed)` : title };
    });
    const shared = { id: SHARED, title: 'From a link' };
    const hasShared = this.linked !== '' || this.current === SHARED;
    return [{ id: OWN, title: 'Your program' }, ...(hasShared ? [shared] : []), ...examples];
  }

  get text(): string {
    return storage.get(key(this.current)) ?? this.original(this.current)!;
  }

  open(id: string): void {
    this.current = id;
    storage.set('oc-open', id);
  }

  openShared(text: string): void {
    this.linked = text;
    storage.set(key(SHARED), text);
    this.open(SHARED);
  }

  save(text: string): void {
    const isOriginal = text === this.original(this.current) && this.current !== SHARED;
    storage.set(key(this.current), isOriginal ? null : text);
  }

  /** Whether `reset` would do anything. */
  get canReset(): boolean {
    return this.current !== OWN && this.current !== SHARED && this.isChanged(this.current);
  }

  reset(): void {
    storage.set(key(this.current), null);
  }

  private isChanged(id: string): boolean {
    return storage.get(key(id)) !== null;
  }

  private original(id: string): string | undefined {
    if (id === OWN) return STARTER;
    if (id === SHARED) return this.linked;
    return EXAMPLES.find((example) => example.id === id)?.text;
  }

  /** The first version of this page kept a single draft. */
  private moveOldDraft(): void {
    const draft = storage.get('oc-draft');
    if (draft === null) return;
    if (storage.get(key(OWN)) === null) storage.set(key(OWN), draft);
    storage.set('oc-draft', null);
  }
}

function key(id: string): string {
  return `oc-program-${id}`;
}
