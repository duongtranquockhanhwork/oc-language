export function byId<T extends Element = HTMLElement>(id: string): T {
  return document.getElementById(id) as unknown as T;
}

/** Text only ever goes in as text, so programs cannot put markup on the page. */
export function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = '',
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children);
  return node;
}

/** Shows the icon with this name in a button. */
export function setIcon(button: HTMLElement, name: string): void {
  button.querySelector('use')!.setAttribute('href', `#i-${name}`);
}

/** Scrolls inside `box` only. `scrollIntoView` would also move the page on small screens. */
export function reveal(box: HTMLElement, top: number, height: number): void {
  if (top < box.scrollTop || top + height > box.scrollTop + box.clientHeight) {
    box.scrollTop = top - box.clientHeight / 3;
  }
}

/** Storage can be full or switched off. The page works without it, it just forgets. */
export const storage = {
  get(key: string): string | null {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  set(key: string, value: string | null): void {
    try {
      if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key, value);
    } catch {}
  },
};

/** A row of tabs, the first one selected. Arrow keys move between them, as in other tab rows. */
export class Tabs {
  private readonly buttons: HTMLButtonElement[];
  private readonly onSelect: (id: string) => void;
  selected = '';

  constructor(row: HTMLElement, titles: Record<string, string>, onSelect: (id: string) => void) {
    this.onSelect = onSelect;
    this.buttons = Object.entries(titles).map(([id, title]) => {
      const button = element('button', '', title);
      button.type = 'button';
      button.role = 'tab';
      button.dataset.id = id;
      button.addEventListener('click', () => this.select(id));
      return button;
    });
    row.append(...this.buttons);
    row.addEventListener('keydown', (event) => {
      const move = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
      if (!move) return;
      const count = this.buttons.length;
      const now = this.buttons.findIndex((button) => button.dataset.id === this.selected);
      const next = this.buttons[(now + move + count) % count]!;
      next.click();
      next.focus();
    });
    this.mark(Object.keys(titles)[0]!);
  }

  select(id: string): void {
    this.mark(id);
    this.onSelect(id);
  }

  private mark(id: string): void {
    this.selected = id;
    for (const button of this.buttons) {
      const isSelected = button.dataset.id === id;
      button.ariaSelected = String(isSelected);
      button.tabIndex = isSelected ? 0 : -1;
    }
  }
}
