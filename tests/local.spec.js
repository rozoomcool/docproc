import { test, expect } from '@playwright/test';
test('local auto sign-in and template JSON before original files', async ({ page }) => {
  await page.goto('http://127.0.0.1:18732/');
  await expect(page.getByText('Personal Team').first()).toBeVisible();
  page.on('dialog', (d) => d.accept('Локальный'));
  await page.getByText('Новый проект').click();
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
  await page
    .getByLabel('Файл схемы')
    .setInputFiles({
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
