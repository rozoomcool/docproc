import { test, expect } from '@playwright/test';
test('local auto sign-in and template JSON before original files', async ({ page }) => {
  await page.goto('http://127.0.0.1:18732/');
  await expect(page.getByText('Личная команда').first()).toBeVisible();
  await page.getByText('Новый проект').click();
  await page.getByLabel('Название проекта').fill('Мой проект');
  await page.getByLabel('Название проекта').press('Enter');
  const file = {
    version: 1,
    count: 1,
    sources: ['Регламент.docx'],
    flows: [
      {
        rule: 'direct',
        inputs: [{ source: 1, index: 1, title: 'Проверка запуска' }],
        target: { index: 0, title: 'Введение' },
      },
    ],
  };
  await page.getByLabel('Файл схемы').setInputFiles({
    name: 'Схема.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(file)),
  });
  await expect(page.locator('.waiting')).toBeVisible();
  await page.getByLabel('Итоговый файл').setInputFiles('static/samples/Руководство.docx');
  await expect(page.locator('.waiting')).not.toContainText('Итоговый DOCX');
  await page.reload();
  await page.getByLabel('Исходные файлы').setInputFiles('static/samples/Регламент.docx');
  await expect(page.locator('.output .inrow')).toHaveCount(1);
  await page.getByText('Сформировать документ').click();
  await expect(page.getByText('Скачать')).toBeVisible();
});

test('project and scheme forms work when the browser blocks native dialogs', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(() => {
    window.prompt = () => {
      throw new Error('prompt is not supported');
    };
    window.confirm = () => {
      throw new Error('confirm is not supported');
    };
  });
  await page.goto('http://127.0.0.1:18732/');
  await page.getByText('Создать первый проект').click();
  const dialog = page.getByRole('dialog');
  const title = dialog.getByLabel('Название проекта');
  await expect(title).toBeFocused();
  await title.fill('    ');
  await expect(dialog.getByRole('button', { name: 'Создать', exact: true })).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(dialog).not.toBeVisible();
  await page.getByText('Новый проект').click();
  await title.fill('  Иллюстрации  ');
  await title.press('Enter');
  await expect(page.locator('.projectname')).toHaveText('Иллюстрации');
  await page.getByText('Создать схему', { exact: true }).click();
  await dialog.getByLabel('Название схемы').press('Enter');
  await expect(page.locator('.tab')).toHaveText('Схема 1');
  await page.getByTitle('Все схемы').click();
  await page.getByTitle('Переименовать').click();
  await dialog.getByLabel('Название схемы').fill('Новая версия');
  await dialog.getByText('Сохранить').click();
  await expect(page.locator('.tab')).toHaveText('Новая версия');
  await page.getByTitle('Все схемы').click();
  await page.getByTitle('Удалить схему').click();
  await dialog.getByText('Отмена').click();
  await expect(page.locator('.tab')).toHaveText('Новая версия');
  await expect(page.locator('footer')).toContainText('Сохранено');
  await page.reload();
  await expect(page.locator('.tab')).toHaveText('Новая версия');
  expect(errors).toEqual([]);
});
