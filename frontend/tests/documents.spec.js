import { test, expect } from '@playwright/test';
import { createServer } from 'node:http';
import { execFileSync } from 'node:child_process';

const files = ['static/samples/Техническое задание.docx', 'static/samples/Регламент.docx'];
async function start(page) {
  await page.goto('http://127.0.0.1:18732/');
  await page.getByText('Новый проект', { exact: true }).click();
  await page.getByLabel('Название проекта').fill('Общий документ');
  await page.getByLabel('Название проекта').press('Enter');
  await page.getByRole('button', { name: 'Создать схему' }).last().click();
  await page.getByLabel('Название схемы').press('Enter');
  await page.getByLabel('Итоговый файл').setInputFiles('static/samples/Руководство.docx');
  await page.getByRole('button', { name: 'Преобразование', exact: true }).click();
  const transform = page.locator('.transform');
  await expect(transform).toBeVisible();
  return transform;
}
async function result(page, action = 'Сформировать документ') {
  const download = page.waitForEvent('download');
  await page.getByText(action, { exact: true }).click();
  await page.getByText('Скачать', { exact: true }).first().click();
  const path = await (await download).path();
  await page.keyboard.press('Escape');
  return JSON.parse(
    execFileSync(
      process.env.DOCPROC_PYTHON,
      [
        '-c',
        `
import sys, json
from docx import Document
doc=Document(sys.argv[1])
print(json.dumps(dict(text=' '.join(p.text for p in doc.paragraphs), tables=len(doc.tables), figures=len(doc.inline_shapes))))
`,
        path,
      ],
      { encoding: 'utf8' },
    ),
  );
}
test('whole DOCX inputs share a transform, preserve media and reorder through JSON and reload', async ({
  page,
}) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  const t = await start(page);
  await t.getByText('Добавить документы').click();
  const picker = page.getByRole('dialog', { name: 'Документы для преобразования' });
  await picker.getByLabel('Загрузить документы в проект').setInputFiles(files);
  await expect(picker.getByRole('checkbox')).toHaveCount(2);
  await picker.getByText('Выбрать все').click();
  await page.screenshot({ path: test.info().outputPath('picker.png') });
  await picker.getByText('Подключить · 2').click();
  const rows = t.locator('.inrow');
  await expect(rows).toHaveCount(2);
  await expect(rows.locator('.react-flow__handle')).toHaveCount(2);
  await expect(page.locator('.whole-doc')).toHaveCount(2);
  await expect(page.locator('.whole-doc').first()).toBeInViewport({ ratio: 0.99999 });
  await expect(page.locator('.react-flow__edge-path')).toHaveCount(2);
  await t.getByText('Добавить документы').click();
  await expect(picker.getByRole('checkbox').first()).toBeDisabled();
  await picker.getByText('Отмена').click();
  await t.getByLabel('Правило').selectOption('direct');
  await t.getByTitle('Добавить в итоговый документ').click();
  await page.getByRole('dialog', { name: 'Выберите раздел' }).getByText('Введение').click();
  await expect(page.locator('.output .inrow')).toHaveCount(1);
  await rows.last().locator('.order-grip').press('Home');
  await expect(rows.first()).toContainText('Регламент.docx');
  await expect(page.locator('footer')).toContainText('Сохранено');
  await page.reload();
  await expect(t.locator('.inrow').first()).toContainText('Регламент.docx');
  await expect(page.locator('.react-flow__edge-path')).toHaveCount(3);
  await expect(page.locator('.whole-doc').first()).toBeInViewport({ ratio: 0.99999 });
  await page.mouse.move(400, 160);
  await page.screenshot({ path: test.info().outputPath('multiple.png') });
  const doc = await result(page);
  expect(doc.tables).toBe(1);
  expect(doc.figures).toBe(1);
  expect(doc.text).toMatch(
    /Перед первым запуском.*Убедитесь.*После перезапуска.*Приложение предназначено.*Для запуска приложения.*Поддерживаются локальный.*После сбоя/,
  );
  expect(doc.text).not.toContain('Назначение системы');
  const exported = page.waitForEvent('download');
  await page.getByText('Сохранить схему').click();
  await page.getByLabel('Файл схемы').setInputFiles(await (await exported).path());
  await expect(page.locator('.tab')).toHaveCount(2);
  await expect(rows.first()).toContainText('Регламент.docx');
  await page
    .locator('.whole-doc')
    .filter({ hasText: 'Регламент.docx' })
    .getByRole('checkbox')
    .last()
    .uncheck();
  const second = await result(page);
  expect(second.tables).toBe(1);
  expect(second.figures).toBe(0);
  expect(errors).toEqual([]);
});

test('drop a file and a block from another file directly on a transformation', async ({ page }) => {
  const t = await start(page);
  await page.getByLabel('Исходные файлы').setInputFiles(files);
  const file = page.locator('.fileRow').first().getByTitle('Техническое задание.docx');
  await expect(page.locator('.fileRow')).toHaveCount(2);
  await file.dragTo(t.locator('.cardtop'));
  const rows = t.locator('.inrow');
  await expect(rows).toHaveCount(1);
  await expect(page.locator('.whole-doc')).toHaveCount(1);
  await file.dragTo(t.locator('.cardtop'));
  await expect(page.getByText('Этот источник уже подключён')).toBeVisible();
  await expect(rows).toHaveCount(1);
  await page.locator('.blockRow').nth(1).dragTo(t.locator('.cardtop'));
  await expect(rows).toHaveCount(2);
  await expect(rows.last()).toContainText('Проверка запуска');
  await expect(rows.last().locator('.input-detail')).toHaveText('Регламент.docx');
  await expect(page.locator('.docnode')).toHaveCount(2);
  await t.getByLabel('Правило').selectOption('direct');
  await t.getByTitle('Добавить в итоговый документ').click();
  await page.getByRole('dialog', { name: 'Выберите раздел' }).getByText('Введение').click();
  await expect(page.locator('.react-flow__edge-path')).toHaveCount(3);
  await page.screenshot({ path: test.info().outputPath('mixed.png') });
  const doc = await result(page);
  expect(doc.text).toMatch(/После сбоя.*Убедитесь/);
  expect(doc.text).not.toContain('Перед первым запуском');
  expect(doc.figures).toBe(1);
  expect(doc.tables).toBe(1);
});

test('a single transform with two files fills one template section in the selected input order', async ({
  page,
}) => {
  const t = await start(page);
  await page.getByLabel('Исходные файлы').setInputFiles(files);
  await expect(page.locator('.fileRow')).toHaveCount(2);
  await t.getByText('Добавить документы').click();
  await page.getByText('Выбрать все', { exact: true }).click();
  await page.getByText('Подключить · 2').click();
  await t.getByLabel('Правило').selectOption('direct');
  await t.getByTitle('Добавить в итоговый документ').click();
  await page.getByRole('dialog', { name: 'Выберите раздел' }).getByText('Введение').click();
  await page.getByText('Схема связей', { exact: true }).click();
  await expect(page.locator('[data-target="0"]')).toBeVisible();
  await expect(page.locator('.maprow.warn')).toHaveCount(0);
  await expect(page.locator('.wires g')).toHaveCount(2);
  await page.getByText('Холст', { exact: true }).click();
  await expect(page.locator('.output .section').first().locator('.inrow')).toHaveCount(1);
  // React Flow mounts the rows before it reveals the measured card.
  const grip = t.locator('.inrow').last().locator('.order-grip');
  await expect(grip).toBeVisible();
  await grip.press('Home');
  await expect(t.locator('.inrow').first()).toContainText('Регламент.docx');
  const generated = await result(page, 'Сформировать документ');
  expect(generated.text).toMatch(
    /Введение.*Перед первым запуском.*Приложение предназначено.*Условия запуска/,
  );
  expect(generated.tables).toBe(1);
  expect(generated.figures).toBe(1);
});

test('the bundled test kit restores scheme A and copies selected tables and pictures', async ({
  page,
}) => {
  await page.goto('http://127.0.0.1:18732/');
  await page.getByText('Новый проект', { exact: true }).click();
  await page.getByLabel('Название проекта').fill('Проверка материалов');
  await page.getByLabel('Название проекта').press('Enter');
  await page
    .getByLabel('Файл схемы')
    .setInputFiles('../test materials/04_Схемы/A_Таблицы_и_рисунки.json');
  await page
    .getByLabel('Исходные файлы')
    .setInputFiles('../test materials/01_Исходники/03_Отчёты_900.docx');
  await expect(page.locator('.waiting')).toBeVisible();
  await page
    .getByLabel('Итоговый файл')
    .setInputFiles('../test materials/02_Шаблоны/08_Итоговый_документ_4.docx');
  await expect(page.locator('.output .inrow')).toHaveCount(4);
  const doc = await result(page);
  expect(doc.tables).toBe(2);
  expect(doc.figures).toBe(2);
  expect(doc.text).toMatch(/Ф001.*Ф002.*Ф003.*Ф100/);
});

test('custom instruction reaches the model and the downloaded DOCX keeps its flagged response', async ({
  page,
}) => {
  const requests = [];
  const answer = 'Сводка для проверки. Получено 987 заявок.';
  const service = createServer(async (req, res) => {
    let data = '';
    for await (const chunk of req) data += chunk;
    requests.push(JSON.parse(data).messages);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: answer } }] }));
  });
  await new Promise((resolve) => service.listen(0, '127.0.0.1', resolve));
  try {
    const t = await start(page);
    await page.getByTitle('Настройки ИИ').click();
    await page.locator('.ai-form select').first().selectOption('custom');
    await page.getByLabel('Адрес службы ИИ').fill('http://127.0.0.1:' + service.address().port + '/v1');
    await page.getByPlaceholder('Название модели').fill('test');
    await page.getByRole('dialog').getByText('Сохранить', { exact: true }).click();
    await page.getByLabel('Исходные файлы').setInputFiles(files[0]);
    await page.locator('.blockRow').first().dragTo(t.locator('.cardtop'));
    await expect(t.locator('.inrow')).toHaveCount(1);
    const instruction = 'Напиши краткую сводку.';
    await t.getByPlaceholder('Инструкция преобразования').fill(instruction);
    await t.getByTitle('Добавить в итоговый документ').click();
    await page.getByRole('dialog', { name: 'Выберите раздел' }).getByText('Введение').click();
    await page.getByText('Сформировать документ', { exact: true }).click();
    const doc = await result(page, 'Передать и запустить');
    expect(requests).toHaveLength(1);
    expect(requests[0][0].content).toContain(instruction);
    expect(requests[0][1].content).toContain('Приложение предназначено');
    expect(doc.text).toContain(answer);
    await expect(t.locator('.phase')).toHaveText('Изменено');
    await page.locator('footer').getByText('Документ готов').click();
    await expect(page.locator('.effects')).toContainText('Преобразовать → раздел 1 · Изменено');
    await expect(page.locator('.jobs .warn')).toContainText('Ответ ИИ вставлен');
  } finally {
    service.close();
  }
});
