import { test as base, expect, type Page } from '@playwright/test';

/** Opens the playground, and fails when anything goes wrong behind its back. */
const test = base.extend({
  page: async ({ page }, use) => {
    const problems: string[] = [];
    page.on('pageerror', (error) => problems.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error') problems.push(message.text());
    });
    await page.goto('/');
    await use(page);
    expect(problems).toEqual([]);
  },
});

const status = (page: Page) => page.locator('#status');
const output = (page: Page) => page.locator('#output');
const code = (page: Page) => page.locator('.cm-content');
const button = (page: Page, name: string) =>
  page.getByRole('toolbar').getByRole('button', { name, exact: true });

/** Replaces the program, as if the new one had been pasted. */
async function write(page: Page, text: string): Promise<void> {
  await code(page).click();
  await page.keyboard.press('ControlOrMeta+a');
  await code(page).evaluate((node, text) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', text);
    node.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true }));
  }, text);
}

/** On a phone, one panel shows at a time. */
async function show(page: Page, panel: string): Promise<void> {
  const tab = page.locator('#panel-tabs').getByText(panel);
  if (await tab.isVisible()) await tab.click();
}

function variable(page: Page, name: string) {
  return page
    .locator('#variables .entry')
    .filter({ has: page.getByText(name, { exact: true }) })
    .locator('span')
    .nth(1);
}

test('the first visit shows a run that can be moved through', async ({ page }) => {
  await expect(page.locator('#moment')).toHaveText(/^step \d+ of 399$/);
  await expect(output(page)).toContainText('5! = 120');
  await page.locator('#timeline').fill('0');
  await expect(page.locator('#moment')).toHaveText('step 0 of 399');
  await expect(output(page)).toBeEmpty();
  await page.locator('#timeline').press('End');
  await expect(output(page)).toContainText('7 moves');
  await expect(status(page)).toHaveText('Finished after 399 steps.');
});

test('a program runs, and running it again gives other random numbers', async ({ page }) => {
  await write(page, 'print(random(1000000000))');
  await page.locator('#run').click();
  await expect(output(page)).toHaveText(/^\d+\n$/);
  const first = await output(page).textContent();
  await button(page, 'Run again').click();
  await expect(output(page)).toHaveText(/^\d+\n$/);
  expect(await output(page).textContent()).not.toBe(first);
});

test('steps go forwards and backwards', async ({ page }) => {
  await write(page, 'let a = 1\na = 2\na = 3\n');
  await show(page, 'Variables');
  await page.locator('#step').click();
  await expect(page.locator('.now-line')).toHaveText('let a = 1');
  await page.locator('#step').click();
  await expect(variable(page, 'a')).toHaveText('1');
  await page.locator('#step').click();
  await expect(variable(page, 'a')).toHaveText('2');
  await expect(page.locator('.now-line')).toHaveText('a = 3');
  await page.locator('#back').click();
  await expect(variable(page, 'a')).toHaveText('1');
});

test('Play moves by itself until it is paused', async ({ page }) => {
  await write(page, 'let n = 0\nwhile true { n += 1 }');
  await page.locator('#play').click();
  await expect(page.locator('#moment')).toHaveText(/step \d\d of/);
  await page.locator('#play').click();
  const moment = await page.locator('#moment').textContent();
  await page.waitForTimeout(600);
  await expect(page.locator('#moment')).toHaveText(moment!);
});

test('Run stops at breakpoints, also at one on the first line', async ({ page }) => {
  await write(page, 'let a = 1\nfor i in 0..2 {\n  print(i)\n}\n');
  const gutter = page.locator('.cm-breakpoints .cm-gutterElement');
  await gutter.nth(0).click();
  await gutter.nth(2).click();
  await page.locator('#run').click();
  await expect(status(page)).toHaveText('At the breakpoint on line 1.');
  await page.locator('#run').click();
  await expect(status(page)).toHaveText('At the breakpoint on line 3.');
  await page.locator('#run').click();
  await expect(output(page)).toHaveText('0\n');
  await gutter.nth(2).click();
  await page.locator('#run').click();
  await expect(status(page)).toHaveText(/^Finished/);
});

test('a program can ask for input, and does not ask again after going back', async ({ page }) => {
  await write(page, 'let name = input("Name? ")\nprint("Hi", name)\nprint(input())');
  await page.locator('#run').click();
  await page.getByLabel('Name?').fill('Bình');
  await page.keyboard.press('Enter');
  await expect(output(page)).toHaveText('Name? Bình\nHi Bình\n');
  await page.getByRole('button', { name: 'No more input' }).click();
  await expect(output(page)).toContainText('nil');
  await page.locator('#timeline').fill('0');
  await page.locator('#step').click();
  await expect(page.locator('#answer')).toBeHidden();
  await expect(output(page)).toHaveText('Name? Bình\n');
});

test('an error while running shows where it came from', async ({ page }) => {
  await write(page, 'fn half(n) {\n  return n / 0\n}\nprint("before")\nhalf(4)\n');
  await page.locator('#run').click();
  await expect(output(page)).toHaveText('before\n');
  await expect(page.locator('.problem')).toContainText('line 2 division by zero');
  await expect(page.locator('.cm-lintRange-error')).toHaveText('n / 0');
  await page.locator('.problem').getByText('line 5').click();
  await expect(code(page)).toBeFocused();
  await page.keyboard.type('// ');
  await page.locator('#run').click();
  await expect(status(page)).toHaveText(/^Finished/);
  await expect(page.locator('.problem')).toHaveCount(0);
});

test('a program with a mistake in it is not started', async ({ page }) => {
  await write(page, 'let count = 1\nprint(cuont)');
  await page.locator('#run').click();
  await expect(page.locator('.problem')).toContainText("'cuont' is not defined");
  await expect(page.locator('.problem')).toContainText("did you mean 'count'?");
  await write(page, 'print("fixed")');
  await page.locator('#run').click();
  await expect(output(page)).toHaveText('fixed\n');
  await expect(page.locator('.problem')).toHaveCount(0);
});

test('an endless loop leaves the page usable', async ({ page }) => {
  await write(page, 'let n = 0\nwhile true {\n  n += 1\n  if n % 1000000 == 0 { print(n) }\n}');
  await page.locator('#run').click();
  // Output appears while the program is still running.
  await expect(output(page)).toContainText('1000000');
  await button(page, 'Stop').click();
  await expect(status(page)).toContainText('Stopped');
  const moment = await page.locator('#moment').textContent();
  await page.locator('#back').click();
  await expect(page.locator('#moment')).not.toHaveText(moment!);
});

test('stepping over a slow call can be stopped', async ({ page }) => {
  await write(page, 'fn forever() { while true { } }\nforever()');
  for (let i = 0; i < 2; i++) await page.locator('#step').click();
  await page.locator('#over').click();
  await expect(status(page)).toHaveText('Running…');
  await button(page, 'Stop').click();
  await expect(status(page)).toContainText('Stopped');
});

test('every program keeps its own changes', async ({ page }) => {
  const programs = page.locator('#program');
  await programs.selectOption({ label: 'Your program' });
  await write(page, 'print("mine")');
  await programs.selectOption({ label: 'Closures' });
  await expect(code(page)).toContainText('// Closures');
  await write(page, 'print("changed")');
  await expect(programs.locator('option:checked')).toHaveText('Closures (changed)');
  await programs.selectOption({ label: 'Your program' });
  await expect(code(page)).toHaveText('print("mine")');

  await programs.selectOption({ label: 'Closures (changed)' });
  await page.reload();
  await expect(code(page)).toHaveText('print("changed")');
  await page.getByRole('button', { name: 'Undo my changes' }).click();
  await expect(code(page)).toContainText('// Closures');
  await expect(programs.locator('option:checked')).toHaveText('Closures');
});

test('a link opens the program without touching your own', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.locator('#program').selectOption({ label: 'Your program' });
  await write(page, 'print("xin chào")');
  await page.locator('#share').click();
  await expect(page.locator('#share')).toContainText('Link copied');
  const link = await page.evaluate(() => navigator.clipboard.readText());

  await write(page, 'print("newer")');
  await page.goto(link);
  await expect(code(page)).toHaveText('print("xin chào")');
  await write(page, 'print("edited")');
  await page.locator('#program').selectOption({ label: 'Your program' });
  await expect(code(page)).toHaveText('print("newer")');
  await page.locator('#program').selectOption({ label: 'From a link' });
  await expect(code(page)).toHaveText('print("edited")');

  await page.goto('/#code=broken');
  await expect(status(page)).toContainText('damaged');
});

test('Format tidies the text and keeps the breakpoints', async ({ page }) => {
  await write(page, 'if true{\nprint( 1 )   ;\n}');
  await page.locator('.cm-breakpoints .cm-gutterElement').nth(1).click();
  await page.getByRole('button', { name: 'Format' }).click();
  await expect(page.locator('.cm-line').nth(0)).toHaveText('if true {');
  await expect(page.locator('.cm-line').nth(1)).toHaveText('  print(1)');
  await page.locator('#run').click();
  await expect(status(page)).toHaveText('At the breakpoint on line 2.');
});

test('names are completed, and explained', async ({ page, isMobile }) => {
  await write(page, 'let starting_value = 5\n');
  await page.keyboard.type('print(starts');
  await expect(page.locator('.cm-completionInfo')).toContainText('starts_with(text, start)');
  await page.keyboard.press('Escape');
  for (let i = 0; i < 6; i++) await page.keyboard.press('Backspace');
  await page.keyboard.type('starting');
  await expect(page.locator('.cm-completionLabel').first()).toHaveText('starting_value');
  // Enter is ignored for a moment after the list appears, so that it does not surprise anyone.
  await page.waitForTimeout(150);
  await page.keyboard.press('Enter');
  await expect(page.locator('.cm-line').nth(1)).toHaveText('print(starting_value)');
  if (isMobile) return;
  await page.locator('#run').click();
  await page
    .locator('.cm-line')
    .nth(1)
    .hover({ position: { x: 100, y: 10 } });
  await expect(page.locator('.cm-tooltip')).toHaveText('starting_value = 5');
});

test('the compiled program shows what it comes from', async ({ page, isMobile }) => {
  await write(page, 'let n = 1\nlet total = n + 2');
  await show(page, 'Bytecode');
  const panel = page.locator('#code');
  await expect(panel).toContainText('total');
  if (!isMobile) {
    await panel.getByText('ADD').hover();
    await expect(page.locator('.pointed')).toHaveText('n + 2');
    await expect(page.locator('#explanation')).toContainText('a b → a + b');
  }
  await page.getByRole('tab', { name: 'Syntax tree' }).click();
  await expect(panel).toContainText('binary');
  await page.getByRole('tab', { name: 'Tokens' }).click();
  await expect(panel.locator('.token')).toHaveCount(10);
});

test('the function list can be searched', async ({ page }) => {
  await page.getByLabel('Built-in functions').fill('sorted copy');
  await expect(page.locator('.function:visible h4')).toHaveText(['sort(array)']);
  await page.getByLabel('Built-in functions').fill('zzz');
  await expect(page.getByText('No function matches')).toBeVisible();
});

test('the chosen theme stays', async ({ page }) => {
  await page.locator('#theme').click();
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
});

test('everything needed to step is on the screen at once', async ({ page }) => {
  for (const id of ['timeline', 'editor', 'run', 'step', 'back', 'code-panel']) {
    if (id === 'code-panel') await show(page, 'Bytecode');
    await expect(page.locator(`#${id}`)).toBeInViewport({ ratio: 0.99 });
  }
  const overflow = () =>
    document.documentElement.scrollWidth - document.documentElement.clientWidth;
  expect(await page.evaluate(overflow)).toBe(0);
});
