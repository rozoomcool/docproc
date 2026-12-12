import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
const base = 'http://127.0.0.1:18732/';
const fixture = (n) => ({
  name: 'Справочник.docx',
  mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  buffer: execFileSync(process.env.DOCPROC_PYTHON, [
    '-c',
    `import sys
from docx import Document
doc = Document()
for i in range(${n}):
    doc.add_heading(f'Раздел {i+1}', 1)
    doc.add_paragraph(f'Для проверки перетаскивания. Содержимое блока {i+1}.')
doc.save(sys.stdout.buffer)`,
  ]),
});
async function openGraph(page, n, blocks, template) {
  await page.goto(base);
  await page.getByText('Новый проект', { exact: true }).click();
  await page.getByLabel('Название проекта').fill('Перемещение');
  await page.getByLabel('Название проекта').press('Enter');
  const rows = n > 400 ? 250 : 100;
  const nodes = Array.from({ length: n }, (_, i) => ({
    kind: 'block',
    source: 1,
    index: i,
    title: 'Раздел ' + (i + 1),
    id: 'n' + i,
    x: 40 + Math.floor(i / rows) * 970,
    y: 40 + (i % rows) * 219,
  }));
  const edges = nodes.map(({ id, index, title }) => ({
    id: 'e' + index,
    source: id,
    target: 'output',
    rule: 'direct',
    section: template ? { title, index } : { title: 'Введение', index: 0 },
  }));
  const data = {
    name: 'Холст',
    version: 2,
    mode: 'template',
    count: 1,
    nodes,
    edges,
    x: 480,
    y: 45,
  };
  const input = fixture(blocks);
  await page.getByLabel('Файл схемы').setInputFiles({
    name: 'Граф.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(data)),
  });
  await expect(page.locator('.waiting')).toBeVisible();
  await page
    .getByLabel('Итоговый файл')
    .setInputFiles(template ? fixture(n) : 'static/samples/Руководство.docx');
  const started = performance.now();
  await page.getByLabel('Исходные файлы').setInputFiles(input);
  await expect(page.locator('.waiting')).toHaveCount(0, { timeout: 45000 });
  await expect(page.locator('.docnode').first()).toBeVisible({ timeout: 45000 });
  await expect(page.locator('footer')).toContainText('Сохранено', { timeout: 45000 });
  return performance.now() - started;
}
async function measure(page, cdp, tag, steps) {
  const target = await page.locator('.docnode').evaluateAll((nodes) => {
    const pane = document.querySelector('.graph').getBoundingClientRect();
    const candidates = [];
    for (const node of nodes) {
      const b = node.getBoundingClientRect(),
        x = b.x + b.width * 0.28,
        y = b.y + b.width * 0.105;
      if (
        x < pane.left + 25 ||
        y < pane.top + 65 ||
        x > pane.right - 160 ||
        y > pane.bottom - 140 ||
        !node.contains(document.elementFromPoint(x, y))
      )
        continue;
      candidates.push({ x, y, key: node.closest('[data-id]').dataset.id });
    }
    return candidates[Math.floor(candidates.length / 2)];
  });
  expect(target).toBeTruthy();
  const { x, y, key } = target;
  let writes = 0;
  const count = (r) => {
    if (r.method() === 'PUT') writes++;
  };
  page.on('request', count);
  const metrics = async () =>
    Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((v) => [v.name, v.value]));
  await page.mouse.move(x, y);
  await page.mouse.down();
  const sample = page.evaluate(
    () =>
      new Promise((resolve) => {
        const frames = [];
        let active = true;
        const frame = (t) => {
          frames.push(t);
          if (active) requestAnimationFrame(frame);
          else resolve(frames);
        };
        window.addEventListener(
          'pointerup',
          () => {
            active = false;
          },
          { once: true, capture: true },
        );
        requestAnimationFrame(frame);
      }),
  );
  const before = await metrics();
  const start = performance.now();
  await page.mouse.move(x + 115, y + 68, { steps });
  const ms = performance.now() - start;
  const after = await metrics();
  const during = writes;
  await page.mouse.up();
  const times = await sample;
  const intervals = times
    .slice(1)
    .map((t, i) => t - times[i])
    .sort((a, b) => a - b);
  const result = {
    tag,
    steps,
    ms: Math.round(ms),
    frames: intervals.length,
    p95: Math.round(intervals[Math.floor(intervals.length * 0.95)] || 0),
    max: Math.round(intervals.at(-1) || 0),
    script: Math.round(1000 * (after.ScriptDuration - before.ScriptDuration)),
    layout: Math.round(1000 * (after.LayoutDuration - before.LayoutDuration)),
    elements: await page.locator('*').count(),
  };
  await expect.poll(() => writes, { timeout: 25000 }).toBeGreaterThan(0);
  await expect(page.locator('footer')).toContainText('Сохранено', { timeout: 25000 });
  page.off('request', count);
  console.log(JSON.stringify({ ...result, save: Math.round(performance.now() - start - ms), writes }));
  expect(during).toBe(0);
  expect(writes).toBe(1);
  const pos = await page.locator('[data-id="' + key + '"] .docnode').boundingBox();
  expect(Math.abs(pos.x + pos.width * 0.28 - x - 115)).toBeLessThan(2 + 115 / steps);
}
for (const n of (process.env.DRAG_BENCH || '').split(',').filter(Boolean).map(Number)) {
  test('drag benchmark ' + n, async ({ page }) => {
    test.setTimeout(180000);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Performance.enable');
    const ms = await openGraph(page, n, Math.max(1000, n), process.env.DRAG_MODE !== 'new');
    console.log('load', n, Math.round(ms));
    await page.screenshot({ path: test.info().outputPath('board.png') });
    await measure(page, cdp, n, 32);
  });
}

test('a group drag moves just the selection, keeps links and persists once', async ({ page }) => {
  await openGraph(page, 3, 1000, true);
  const items = page.locator('.docnode');
  await expect(items.first()).toBeInViewport({ ratio: 1 });
  await expect(page.locator('.react-flow__edge')).toHaveCount(3);
  const snapshot = () =>
    items.evaluateAll((nodes) => nodes.map((el) => el.closest('.react-flow__node').style.transform));
  const before = await snapshot();
  const writes = [];
  page.on('request', (req) => {
    if (req.method() === 'PUT') writes.push(req.postDataJSON());
  });
  await items.nth(0).locator('.cardtop').click();
  await items
    .nth(1)
    .locator('.cardtop')
    .click({ modifiers: ['Shift'] });
  await expect(page.locator('.react-flow__node.selected .card')).toHaveCount(2);
  const rect = await items.first().locator('.cardtop').boundingBox();
  await page.mouse.move(rect.x + 35, rect.y + 10);
  await page.mouse.down();
  await page.mouse.move(rect.x + 139, rect.y + 25, { steps: 20 });
  const moving = await snapshot();
  expect(moving[0]).not.toBe(before[0]);
  expect(moving[1]).not.toBe(before[1]);
  expect(moving[2]).toBe(before[2]);
  expect(writes).toHaveLength(0);
  await expect(page.locator('.react-flow__edge')).toHaveCount(3);
  await page.mouse.up();
  await expect.poll(() => writes.length).toBe(1);
  await expect(page.locator('footer')).toContainText('Сохранено');
  expect(writes[0].sheets[0].nodes[0].x).toBe(writes[0].sheets[0].nodes[1].x);
  await page.reload();
  await expect.poll(snapshot).toEqual(moving);
  await expect(page.locator('.react-flow__edge')).toHaveCount(3);
  await expect(page.locator('.column.blocks .index').first()).toHaveText('1000');
  expect(await page.locator('.blockRow').count()).toBeLessThan(35);
  const list = page.locator('.column.blocks .scroll');
  await list.hover();
  await page.mouse.wheel(0, 100000);
  await expect(list.getByTitle('Раздел 1000')).toBeInViewport();
  await page.getByPlaceholder('Найти блок').fill('Содержимое блока 987.');
  await expect(page.locator('.blockRow')).toHaveCount(1);
  await page.locator('.blockRow').getByTitle('На холст').click();
  await expect(page.locator('.docnode').last()).toContainText('Раздел 987');
});
test('template wire follows the pointer, supports Escape and connects on drop', async ({ page }) => {
  await openGraph(page, 3, 150, true);
  await page.getByText('Схема связей', { exact: true }).click();
  const group = page.locator('.wires g');
  await expect(group).toHaveCount(3);
  const a = await page.locator('[data-row$=":4"]').boundingBox();
  const b = await page.locator('[data-target="2"]').boundingBox();
  for (const cancel of [true, false]) {
    await page.mouse.move(a.x + 80, a.y + 15);
    await page.mouse.down();
    await page.mouse.move(b.x + 40, b.y + 12, { steps: 14 });
    await expect(page.locator('.maprow.hoverTarget')).toHaveCount(1);
    if (cancel) await page.keyboard.press('Escape');
    await page.mouse.up();
    await expect(page.locator('.maprow.hoverTarget')).toHaveCount(0);
    await expect(group).toHaveCount(cancel ? 3 : 4);
  }
});
test('moving Output keeps its links anchored through a save and reload', async ({ page }) => {
  await openGraph(page, 4, 10, true);
  const output = page.locator('.react-flow__node[data-id="output"]');
  // Fractional React Flow zoom can round a fully visible ratio down to 0.99999988.
  await expect(output).toBeInViewport({ ratio: 0.999999 });
  const header = await output.locator('.cardtop').boundingBox();
  const link = page.locator('.react-flow__edge-path').first();
  const old = await link.getAttribute('d');
  const save = page.waitForResponse((r) => r.request().method() === 'PUT' && r.ok());
  await page.mouse.move(header.x + 35, header.y + 10);
  await page.mouse.down();
  await page.mouse.move(header.x + 105, header.y + 28, { steps: 10 });
  await expect(link).not.toHaveAttribute('d', old);
  const final = await output.evaluate((el) => el.style.transform);
  await page.mouse.up();
  await save;
  await page.reload();
  await expect(output).toBeVisible();
  expect(await output.evaluate((el) => el.style.transform)).toBe(final);
  await expect(page.locator('.react-flow__edge-path')).toHaveCount(4);
  await expect(page.locator('.output .inrow')).toHaveCount(4);
});

// Check actual SVG endpoints, including the case where a reorder does not
// trigger a ResizeObserver notification because the node height is unchanged.
async function checkPorts(page, names) {
  const rows = page.locator('.output .inrow');
  await expect(rows.locator('.clip')).toHaveText(names);
  const sections = await page.locator('.output .section').count();
  await expect(page.locator('.output .next-input .react-flow__handle')).toHaveCount(sections);
  await expect(page.locator('.output [data-handleid="append"]')).toHaveCount(0);
  await expect
    .poll(() =>
      rows.evaluateAll((rows) => {
        const ids = new Set();
        for (const row of rows) {
          const port = row.querySelector('.react-flow__handle');
          if (!port) return false;
          const id = port.dataset.handleid.slice('input-'.length);
          if (!id || ids.has(id)) return false;
          ids.add(id);
          const path = document.querySelector(
            `.react-flow__edge[data-id="${id}"] .react-flow__edge-path`,
          );
          if (!path) return false;
          const end = path.getPointAtLength(path.getTotalLength()).matrixTransform(path.getScreenCTM());
          const box = row.getBoundingClientRect();
          const dot = port.getBoundingClientRect();
          if (
            Math.abs(end.y - box.top - box.height / 2) > 1 ||
            Math.abs(end.x - dot.left) > 1 ||
            Math.abs(end.y - dot.top - dot.height / 2) > 1
          )
            return false;
        }
        return true;
      }),
    )
    .toBe(true);
}

test('separate Output ports follow drag, buttons and numbers through save, export and DOCX', async ({
  page,
}) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (['error', 'warning'].includes(m.type())) errors.push(m.text());
  });
  await openGraph(page, 3, 6, false);
  const rows = page.locator('.output .inrow');
  const [a, b, c] = ['Раздел 1', 'Раздел 2', 'Раздел 3'];
  await checkPorts(page, [a, b, c]);
  const before = await rows
    .locator('.react-flow__handle')
    .evaluateAll((els) => els.map((el) => el.dataset.handleid));
  const output = page.locator('[data-id="output"].react-flow__node');
  const position = await output.evaluate((e) => e.style.transform);
  const writes = [];
  page.on('request', (r) => {
    if (r.method() === 'PUT') writes.push(r.postDataJSON());
  });
  await page.getByRole('button', { name: 'Уменьшить' }).click();
  const grip = await rows.first().locator('.order-grip').boundingBox();
  const bottom = await rows.last().locator('.order-grip').boundingBox();
  for (const cancel of [true, false]) {
    await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
    await page.mouse.down();
    await page.mouse.move(bottom.x + bottom.width / 2, bottom.y + bottom.height / 2, { steps: 10 });
    await expect(rows.last()).toHaveAttribute('data-drop', 'after');
    expect(writes.length).toBe(0);
    if (cancel) await page.keyboard.press('Escape');
    await page.mouse.up();
    await expect(page.locator('[data-drop],.sorting')).toHaveCount(0);
    await checkPorts(page, cancel ? [a, b, c] : [b, c, a]);
  }
  await expect(page.locator('footer')).toContainText('Сохранено');
  expect(writes).toHaveLength(1);
  await expect(rows.last().locator('.react-flow__handle')).toHaveAttribute('data-handleid', before[0]);
  await rows.last().hover();
  await expect(page.locator('.react-flow__edge[data-traced]')).toHaveCount(1);
  await expect(page.locator('.react-flow__node[data-traced]')).toContainText(a);
  await rows.last().getByTitle('Переместить выше').click();
  await checkPorts(page, [b, a, c]);
  await rows.first().locator('.order-grip').press('ArrowDown');
  await checkPorts(page, [a, b, c]);
  await expect(page.getByLabel('Способ сборки')).toHaveCount(0);
  await expect(page.getByLabel('Порядок блоков', { exact: true })).toHaveValue('manual');
  await expect(page.locator('.output .warn')).toHaveCount(0);
  const number = rows.last().locator('.order-number');
  await number.fill('1');
  await number.press('Enter');
  await checkPorts(page, [c, a, b]);
  await expect(page.locator('.output .section')).toHaveCount(4);
  await checkPorts(page, [c, a, b]);
  expect(await output.evaluate((e) => e.style.transform)).toBe(position);
  await expect(page.locator('footer')).toContainText('Сохранено');
  await page.reload();
  await checkPorts(page, [c, a, b]);
  const file = page.waitForEvent('download');
  await page.getByText('Сохранить схему', { exact: true }).click();
  await page.getByLabel('Файл схемы').setInputFiles(await (await file).path());
  await expect(page.locator('.tab')).toHaveCount(2);
  await checkPorts(page, [c, a, b]);
  await page.getByText('Сформировать документ', { exact: true }).click();
  const download = page.waitForEvent('download');
  await page.getByText('Скачать', { exact: true }).click();
  const text = execFileSync(
    process.env.DOCPROC_PYTHON,
    [
      '-c',
      'import sys,docx; print("\\n".join(p.text for p in docx.Document(sys.argv[1]).paragraphs))',
      await (await download).path(),
    ],
    { encoding: 'utf8' },
  );
  expect(text.match(/блока \d+/g)).toEqual(['блока 3', 'блока 1', 'блока 2']);
  expect(errors).toEqual([]);
});

test('disconnect, reconnect and multiple wires to one template section use distinct ports', async ({
  page,
}) => {
  await openGraph(page, 3, 6, true);
  const rows = page.locator('.output .inrow');
  const [a, b, c] = ['Раздел 1', 'Раздел 2', 'Раздел 3'];
  const connectTo = async (target) => {
    const from = await page.locator('.docnode .react-flow__handle-right').nth(1).boundingBox();
    const to = await target.boundingBox();
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 12 });
    await page.mouse.up();
  };
  await checkPorts(page, [a, b, c]);
  await rows.nth(1).getByTitle('Отключить').click();
  await checkPorts(page, [a, c]);
  await connectTo(page.locator('.output [data-handleid="section-0"]'));
  await expect(page.locator('.output .section').first().locator('.inrow')).toHaveCount(2);
  await checkPorts(page, [a, b, c]);
  await expect(page.locator('.output [data-handleid="append"]')).toHaveCount(0);
  await rows.nth(1).locator('.order-grip').press('Home');
  await checkPorts(page, [b, a, c]);
  await expect(rows.last().locator('.order-number')).toHaveValue('1');
  await rows.first().locator('button.clip').click();
  await page.getByLabel('Раздел итогового документа').selectOption('2');
  await page.getByText('Сохранить', { exact: true }).click();
  await checkPorts(page, [a, c, b]);
  await expect(rows.last().locator('.order-number')).toHaveValue('2');
  await expect(page.locator('footer')).toContainText('Сохранено');
  await page.reload();
  await checkPorts(page, [a, c, b]);
});

test('required DOCX, direct drop, section buttons, order in a downloaded DOCX and replacement', async ({
  page,
}) => {
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(base);
  await page.getByText('Новый проект', { exact: true }).click();
  await page.getByLabel('Название проекта').fill('Разделы');
  await page.getByLabel('Название проекта').press('Enter');
  await page.getByText('Создать схему', { exact: true }).click();
  await page.getByLabel('Название схемы').press('Enter');
  await page.getByLabel('Исходные файлы').setInputFiles(fixture(5));
  const library = page.locator('.blockRow');
  const output = page.locator('.card.output');
  const sections = output.locator('.section');
  const first = sections.first();
  const second = sections.nth(1);
  const run = page.getByText('Сформировать документ', { exact: true });
  await expect(library).toHaveCount(5);
  await expect(library.first().getByTitle('На холст')).toBeDisabled();
  await expect(run).toBeDisabled();
  await library.first().getByTitle('Исходный текст').click();
  await expect(page.getByRole('dialog')).toContainText('Содержимое блока 1');
  await page.keyboard.press('Escape');
  await page.getByLabel('Итоговый файл').setInputFiles(fixture(0));
  await expect(page.getByText(/В итоговом DOCX нет разделов/)).toBeVisible();
  await expect(library.first().getByTitle('На холст')).toBeDisabled();
  await page.getByLabel('Итоговый файл').setInputFiles('static/samples/Руководство.docx');
  await expect(sections).toHaveCount(4);
  await first.locator('.next-label').click();
  const picker = page.getByRole('dialog');
  await picker.getByLabel('Поиск').fill('Раздел 4');
  await picker.getByText('Раздел 4').click();
  await checkPorts(page, ['Раздел 4']);
  await library.nth(2).dragTo(second.locator('.next-label'));
  await library.nth(1).dragTo(first.locator('.next-label'));
  await checkPorts(page, ['Раздел 2', 'Раздел 4', 'Раздел 3']);
  await expect(page.getByLabel('Порядок блоков', { exact: true })).toHaveValue('source');
  await page.getByLabel('Порядок блоков', { exact: true }).selectOption('manual');
  await checkPorts(page, ['Раздел 2', 'Раздел 4', 'Раздел 3']);
  await first.locator('.order-grip').last().press('Home');
  await checkPorts(page, ['Раздел 4', 'Раздел 2', 'Раздел 3']);
  await expect(page.locator('.docnode')).toHaveCount(3);
  await expect(first.locator('.react-flow__handle')).toHaveCount(3);
  await expect(second.locator('.react-flow__handle')).toHaveCount(2);
  const add = page.locator('.docnode').filter({ hasText: 'Раздел 3' }).getByText('В документ');
  await add.click();
  await picker.getByLabel('Поиск').fill('Введение');
  await page.keyboard.press('Escape');
  await checkPorts(page, ['Раздел 4', 'Раздел 2', 'Раздел 3']);
  await first.locator('.next-label').click();
  await picker.getByText('Раздел 3').click();
  await checkPorts(page, ['Раздел 4', 'Раздел 2', 'Раздел 3', 'Раздел 3']);
  const grip = first.locator('.order-grip');
  await grip.last().dragTo(grip.first());
  const order = ['Раздел 3', 'Раздел 4', 'Раздел 2', 'Раздел 3'];
  await checkPorts(page, order);
  const save = page.waitForEvent('download');
  await page.getByText('Сохранить схему').click();
  await page.getByLabel('Файл схемы').setInputFiles(await (await save).path());
  await expect(page.locator('.tab')).toHaveCount(2);
  await checkPorts(page, order);
  await expect(page.locator('footer')).toContainText('Сохранено');
  await page.reload();
  await checkPorts(page, order);
  await run.click();
  const download = page.waitForEvent('download');
  await page.getByText('Скачать', { exact: true }).first().click();
  const text = execFileSync(
    process.env.DOCPROC_PYTHON,
    [
      '-c',
      'import sys,docx; print(" ".join(p.text for p in docx.Document(sys.argv[1]).paragraphs))',
      await (await download).path(),
    ],
    { encoding: 'utf8' },
  );
  expect(text).toMatch(/Введение.*блока 3.*блока 4.*блока 2.*Условия запуска.*блока 3.*Проверка/);
  await page.keyboard.press('Escape');
  await page.getByLabel('Итоговый файл').setInputFiles('static/samples/Техническое задание.docx');
  await expect(output.locator('.warn')).toBeVisible();
  await expect(page.locator('footer')).toContainText('Сохранено');
  await page.reload();
  await expect(output.locator('.warn')).toBeVisible();
  await expect(output.locator('.inrow')).toHaveCount(4);
  await expect(run).toBeDisabled();
  await output.locator('.inrow button.clip').first().click();
  await picker.getByLabel('Раздел итогового документа').selectOption('0');
  await picker.getByText('Сохранить', { exact: true }).click();
  await expect(first.locator('.inrow')).toHaveCount(1);
  await expect(page.locator('footer')).toContainText('Сохранено');
  expect(errors).toEqual([]);
});

test('searching one thousand sections keeps the new source visible and targets the last heading', async ({
  page,
}) => {
  await page.goto(base);
  await page.getByText('Новый проект', { exact: true }).click();
  await page.getByLabel('Название проекта').fill('Справочник');
  await page.getByLabel('Название проекта').press('Enter');
  await page.getByText('Создать схему', { exact: true }).click();
  await page.getByLabel('Название схемы').press('Enter');
  await page.getByLabel('Итоговый файл').setInputFiles(fixture(1000));
  await expect(page.locator('.section .next-input')).toHaveCount(1000);
  await page.getByLabel('Исходные файлы').setInputFiles('static/samples/Регламент.docx');
  await page.getByTitle('На холст').first().click();
  const source = page.locator('.docnode');
  await expect(source).toBeInViewport({ ratio: 0.99999 });
  await source.getByText('В документ').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Поиск').fill('Раздел 1000');
  await dialog.getByText('Раздел 1000').click();
  await expect(page.locator('.section').last().locator('.inrow')).toContainText('Первый запуск');
  await expect(page.locator('.output .next-input .react-flow__handle')).toHaveCount(1000);
  await expect(source).toBeInViewport({ ratio: 0.99999 });
  await expect(page.locator('footer')).toContainText('Сохранено');
});
