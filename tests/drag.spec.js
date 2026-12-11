import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
const base = 'http://127.0.0.1:18732/';
const fixture = (n) => ({
  name: 'Справочник.docx',
  mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  buffer: execFileSync('.venv/bin/python', [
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
    section: template ? { title, index } : null,
  }));
  const data = {
    name: 'Холст',
    version: 2,
    mode: template ? 'template' : 'new',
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
  if (template) await page.getByLabel('Итоговый файл').setInputFiles(fixture(n));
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
    const ms = await openGraph(page, n, Math.max(1000, n), true);
    console.log('load', n, Math.round(ms));
    await page.screenshot({ path: test.info().outputPath('board.png') });
    await measure(page, cdp, n, 32);
  });
}

test('a group drag moves just the selection, keeps links and persists once', async ({ page }) => {
  await openGraph(page, 3, 1000, false);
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
  await expect(output).toBeInViewport({ ratio: 1 });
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
