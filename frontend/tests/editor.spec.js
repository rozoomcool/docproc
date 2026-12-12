import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
const visit = async (page, name, url = '/') => {
  await page.goto(url);
  const index = [
    'Lan',
    'Invite',
    'Alice',
    'Bob',
    'Retry',
    'Test',
    'Writer',
    'Editor',
    'First',
    'Second',
    'ServerAI',
    'Observer',
  ].indexOf(name);
  const row = readFileSync(process.env.DOCPROC_TEST_DIR + '/Участники_01-12.tsv', 'utf8').split(/\r?\n/)[
    index + 1
  ];
  const [, email, password] = row.split('\t');
  await expect(page.getByText('Создать аккаунт')).toHaveCount(0);
  await page.getByLabel('Почта').fill(email);
  await page.getByLabel('Пароль').fill(password);
  await page.getByRole('button', { name: 'Войти' }).click();
  await expect(page.getByText('Личная команда').first()).toBeVisible();
};
const openTeam = async (page) => {
  await page.getByText('Создать команду', { exact: true }).click();
  await page.getByLabel('Название команды').fill('Документы');
  await page.getByRole('dialog').getByRole('button', { name: 'Создать', exact: true }).click();
};

test('LAN HTTP copies the full invitation without accessing the Clipboard API', async ({
  page,
  baseURL,
}) => {
  // Loopback is a secure context in Chromium. Route a non-loopback origin to the test server.
  const origin = 'http://docproc.test';
  await page.route(origin + '/**', async (route) => {
    const url = route.request().url().replace(origin, baseURL);
    const headers = { ...route.request().headers(), origin: baseURL, host: new URL(baseURL).host };
    const response = await route.fetch({ url, headers });
    await route.fulfill({ response });
  });
  await visit(page, 'Lan', origin + '/');
  await openTeam(page);
  expect(await page.evaluate(() => window.isSecureContext)).toBe(false);
  await page.evaluate(() => {
    window.clipboardReads = 0;
    Object.defineProperty(navigator, 'clipboard', {
      get() {
        window.clipboardReads++;
      },
    });
    document.addEventListener('copy', (event) => {
      event.preventDefault();
      const field = document.activeElement;
      window.copied = field.value.slice(field.selectionStart, field.selectionEnd);
    });
  });
  await page.getByRole('button', { name: 'Пригласить' }).click();
  const input = page.getByLabel('Ссылка-приглашение');
  const link = await input.inputValue();
  expect(link).toMatch(/^http:\/\/docproc\.test\/#join=.+/);
  await page.getByRole('button', { name: 'Выделить ссылку' }).click();
  await expect(input).toBeFocused();
  expect(await input.evaluate((el) => el.value.slice(el.selectionStart, el.selectionEnd))).toBe(link);
  await page.getByRole('button', { name: 'Скопировать ссылку' }).click();
  await expect(page.getByRole('status')).toHaveText('Ссылка скопирована');
  expect(await page.evaluate(() => [window.clipboardReads, window.copied])).toEqual([0, link]);
});

test('team invitation stays selectable when copying is blocked and supports retry', async ({ page }) => {
  await visit(page, 'Invite');
  await openTeam(page);
  const invite = page.getByRole('button', { name: 'Пригласить' });
  const dialog = page.getByRole('dialog', { name: 'Приглашение в команду' });
  const input = dialog.getByLabel('Ссылка-приглашение');
  const copy = dialog.getByRole('button', { name: 'Скопировать ссылку' });

  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
    document.execCommand = (command) => {
      if (command !== 'copy') return false;
      const field = document.activeElement;
      window.copied = field.value.slice(field.selectionStart, field.selectionEnd);
      return true;
    };
  });
  await invite.click();
  const link = await input.inputValue();
  await copy.click();
  await expect(dialog).not.toBeVisible();
  expect(await page.evaluate(() => window.copied)).toBe(link);
  await expect(page.getByRole('status')).toHaveText('Ссылка скопирована');

  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async () => {
          throw new DOMException('Denied', 'NotAllowedError');
        },
      },
    });
    document.execCommand = () => false;
  });
  await invite.click();
  const retryLink = await input.inputValue();
  await copy.click();
  await expect(dialog.getByRole('alert')).toContainText('вручную');
  await expect(input).toBeFocused();
  expect(await input.evaluate((el) => el.value.slice(el.selectionStart, el.selectionEnd))).toBe(
    retryLink,
  );

  await page.evaluate(() => {
    navigator.clipboard.writeText = async (value) => {
      window.copied = value;
    };
  });
  await copy.click();
  await expect(dialog).not.toBeVisible();
  expect(await page.evaluate(() => window.copied)).toBe(retryLink);
});

test('a shared graph, restored tabs, template and generated DOCX', async ({ browser, page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  const peer = await browser.newPage();
  peer.on('pageerror', (e) => errors.push(e.message));
  await visit(page, 'Alice');
  await visit(peer, 'Bob');
  await page.screenshot({ path: 'test-results/home.png' });
  await page.getByText('Создать команду', { exact: true }).click();
  await page.getByLabel('Название команды').fill('Отдел');
  await page.getByRole('dialog').getByRole('button', { name: 'Создать', exact: true }).click();
  await page.getByText('Пригласить', { exact: true }).click();
  const link = await page.getByLabel('Ссылка-приглашение').inputValue();
  await page.keyboard.press('Escape');
  await peer.goto(link);
  await peer.getByText('Принять приглашение', { exact: true }).click();
  await page.getByText('Открыть пример', { exact: true }).click();
  await expect(page.locator('.react-flow__node')).toHaveCount(4);
  await expect(page.locator('.react-flow__edge')).toHaveCount(3);
  await expect(page.locator('.card.output')).toBeInViewport({ ratio: 0.99999 });
  await page.screenshot({ path: 'test-results/editor.png' });
  await peer.reload();
  await peer.getByText('Демонстрация', { exact: true }).first().click();
  await expect(peer.locator('.react-flow__node')).toHaveCount(4);
  await page.mouse.move(840, 450);
  await expect(peer.locator('.peer-cursor')).toHaveCount(1);
  await page.getByText('Преобразование', { exact: true }).first().click();
  await expect(peer.locator('.react-flow__node')).toHaveCount(5);
  await page.getByText('Сформировать документ', { exact: true }).click();
  await expect(page.getByText('Скачать', { exact: true }).first()).toBeVisible();
  await page.keyboard.press('Escape');
  await page.reload();
  await expect(page.locator('.react-flow__node')).toHaveCount(5);
  await page.getByText('Схема связей', { exact: true }).click();
  await expect(page.locator('.wires g')).toHaveCount(3);
  await page.screenshot({ path: 'test-results/map.png' });
  await page.getByText('Сформировать документ', { exact: true }).click();
  await expect(page.getByText('Скачать', { exact: true })).toHaveCount(2);
  await page.getByRole('button', { name: 'Удалить задание' }).first().click();
  const confirmation = page.getByRole('dialog', { name: 'Удалить задание и результат?' });
  await confirmation.getByRole('button', { name: 'Удалить', exact: true }).click();
  await expect(confirmation).not.toBeVisible();
  await expect(page.getByText('Скачать', { exact: true })).toHaveCount(1);
  expect(errors).toEqual([]);
});

test('project form keeps the name on a server error and supports retry', async ({ page }) => {
  await page.addInitScript(() => {
    window.prompt = () => {
      throw new Error('prompt is not supported');
    };
  });
  await visit(page, 'Retry');
  await page.route(
    '**/api/projects',
    (route) =>
      route.fulfill({
        status: 503,
        json: { detail: 'Сервер временно недоступен' },
      }),
    { times: 1 },
  );
  await page.getByText('Создать первый проект').click();
  const dialog = page.getByRole('dialog', { name: 'Новый проект' });
  const input = dialog.getByLabel('Название проекта');
  const create = dialog.getByRole('button', { name: 'Создать', exact: true });
  await input.fill('Инструкции');
  await create.click();
  await expect(dialog.getByRole('alert')).toHaveText('Сервер временно недоступен');
  await expect(input).toHaveValue('Инструкции');
  await create.click();
  await expect(page.locator('.projectname')).toHaveText('Инструкции');
});

test('from empty project to drag, connect, edit, export and restore', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  await visit(page, 'Test');
  await page.getByText('Новый проект', { exact: true }).click();
  await page.getByLabel('Название проекта').fill('Мой проект');
  await page.getByLabel('Название проекта').press('Enter');
  await page
    .getByLabel('Исходные файлы')
    .setInputFiles(['static/samples/Регламент.docx', 'static/samples/Техническое задание.docx']);
  await expect(page.locator('.fileRow')).toHaveCount(2);
  await page.getByRole('button', { name: 'Создать схему' }).last().click();
  await page.getByLabel('Название схемы').press('Enter');
  const pane = page.locator('.react-flow__pane');
  await expect(pane).toBeVisible();
  await expect(page.locator('.output .react-flow__handle')).toHaveCount(0);
  await expect(page.getByTitle('На холст').first()).toBeDisabled();
  await expect(page.locator('.blockRow').first()).toHaveAttribute('draggable', 'false');
  await expect(page.locator('.fileRow button').first()).toHaveAttribute('draggable', 'false');
  await expect(page.getByRole('button', { name: 'Преобразование', exact: true })).toBeDisabled();
  await expect(page.getByText('Сформировать документ')).toBeDisabled();
  await expect(page.getByLabel('Способ сборки')).toHaveCount(0);
  const chooser = page.waitForEvent('filechooser');
  await page.getByText('Выбрать итоговый документ').click();
  await (await chooser).setFiles('static/samples/Руководство.docx');
  await expect(page.locator('.output .section')).toHaveCount(4);
  await page
    .locator('.blockRow')
    .nth(1)
    .dragTo(pane, { targetPosition: { x: 200, y: 220 } });
  const source = page.locator('.docnode .react-flow__handle-right');
  await expect(source).toBeVisible();
  const dest = page.locator('.output [data-handleid="section-1"]');
  const drag = async (a, b) => {
    const r = await a.boundingBox(),
      s = await b.boundingBox();
    await page.mouse.move(r.x + r.width / 2, r.y + r.height / 2);
    await page.mouse.down();
    await page.mouse.move(s.x + s.width / 2, s.y + s.height / 2, { steps: 20 });
    await page.mouse.up();
  };
  await expect(dest).toBeInViewport();
  await page.screenshot({ path: 'test-results/drag.png' });
  await drag(source, dest);
  await expect(page.locator('.output .inrow')).toHaveCount(1);
  await page.locator('.docnode input').first().uncheck();
  await page.getByText('Схема связей', { exact: true }).click();
  await expect(page.locator('.wires g')).toHaveCount(1);
  await page.locator('.mapping .maprow').first().click();
  await page.locator('[data-target="0"]').click();
  await expect(page.locator('.wires g')).toHaveCount(2);
  await page.locator('.wires g text').first().dblclick();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.getByRole('dialog').getByLabel('Правило').selectOption('custom');
  await page.getByPlaceholder('Инструкция преобразования').fill('Смени время');
  await page.getByText('Сохранить', { exact: true }).click();
  await expect(page.locator('.mapping .maprow.warn')).toHaveCount(0);
  await page.locator('.wires g text').last().dblclick();
  await page.getByLabel('Раздел итогового документа').selectOption('2');
  await page.getByText('Сохранить', { exact: true }).click();
  await expect(page.locator('.wires g')).toHaveCount(2);
  const download = page.waitForEvent('download');
  await page.getByText('Сохранить схему', { exact: true }).click();
  const json = await (await download).path();
  await page.getByLabel('Файл схемы').setInputFiles(json);
  await expect(page.locator('.tab')).toHaveCount(2);
  await expect(page.locator('.output .inrow')).toHaveCount(2);
  await page.getByText('Схема связей', { exact: true }).click();
  await expect(page.locator('.wires')).toContainText('Преобразовать');
  await page.locator('.wires g text').first().click();
  await page.keyboard.press('Delete');
  await expect(page.locator('.wires g')).toHaveCount(1);
  expect(errors).toEqual([]);
});
test('concurrent text, movement, Output order, offline edits and reconnect', async ({
  page,
  browser,
}) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  const peer = await browser.newPage({ viewport: { width: 1480, height: 920 } });
  await visit(page, 'Writer');
  await visit(peer, 'Editor');
  await page.getByText('Создать команду', { exact: true }).click();
  await page.getByLabel('Название команды').fill('Отдел');
  await page.getByRole('dialog').getByRole('button', { name: 'Создать', exact: true }).click();
  await page.getByText('Пригласить', { exact: true }).click();
  const link = await page.getByLabel('Ссылка-приглашение').inputValue();
  await page.keyboard.press('Escape');
  await peer.goto(link);
  await peer.getByText('Принять приглашение', { exact: true }).click();
  await page.getByText('Открыть пример', { exact: true }).click();
  await expect(page.locator('.react-flow__node')).toHaveCount(4);
  await peer.reload();
  await peer.getByText('Демонстрация', { exact: true }).first().click();
  await expect(peer.locator('.card.output')).toBeInViewport({ ratio: 0.99999 });
  await page.getByText('Преобразование', { exact: true }).first().click();
  const textarea = (p) => p.locator('.transform textarea');
  await expect(textarea(peer)).toBeVisible();
  await Promise.all([textarea(peer).fill('Добавь '), textarea(page).fill('ссылки')]);
  for (const p of [page, peer]) {
    await expect(textarea(p)).toHaveValue(/Добавь /);
    await expect(textarea(p)).toHaveValue(/ссылки/);
  }
  const rows = (p) => p.locator('.output .inrow');
  await Promise.all([
    page.locator('.blockRow').nth(2).getByTitle('На холст').click(),
    peer.locator('.blockRow').nth(3).getByTitle('На холст').click(),
  ]);
  await expect(page.locator('.docnode')).toHaveCount(5);
  await expect(peer.locator('.docnode')).toHaveCount(5);
  for (const p of [page, peer]) await p.getByText('Выровнять', { exact: true }).click();
  await expect(page.locator('.docnode').last()).toBeInViewport();
  await expect(peer.locator('.docnode').last()).toBeInViewport();
  await Promise.all([
    page.locator('.docnode').filter({ hasText: 'Режимы работы' }).getByText('В документ').click(),
    peer.locator('.docnode').filter({ hasText: 'Надёжность' }).getByText('В документ').click(),
  ]);
  await Promise.all(
    [page, peer].map((p) =>
      p.getByRole('dialog', { name: 'Выберите раздел' }).getByText('Проверка', { exact: true }).click(),
    ),
  );
  await expect(rows(peer)).toHaveCount(5);
  await expect(rows(page)).toHaveCount(5);
  expect(await rows(peer).allTextContents()).toEqual(await rows(page).allTextContents());
  const original = await rows(page).locator('.clip').allTextContents();
  await rows(page).last().locator('.order-grip').press('Home');
  const reordered = [...original.slice(0, 2), original.at(-1), ...original.slice(2, -1)];
  await expect(rows(peer).locator('.clip')).toHaveText(reordered);
  await expect(rows(page).locator('.clip')).toHaveText(reordered);
  await peer.context().setOffline(true);
  await textarea(peer).fill('Новое правило');
  await expect(peer.locator('footer')).toContainText('Не сохранено');
  await page.locator('.docnode input').first().uncheck();
  await peer.context().setOffline(false);
  await expect(textarea(page)).toHaveValue('Новое правило', { timeout: 10000 });
  await expect(peer.locator('.docnode input').first()).not.toBeChecked();
  await page.screenshot({ path: 'test-results/shared.png' });
  await page.locator('.transform .add-documents').click();
  await page.getByRole('dialog').getByText('Выбрать все').click();
  await page.getByRole('dialog').getByText('Подключить · 2').click();
  const inputs = (p) => p.locator('.transform .inrow');
  await expect(inputs(peer)).toHaveCount(2);
  await expect(peer.locator('.transform .inrow .react-flow__handle')).toHaveCount(2);
  await inputs(peer).last().locator('.order-grip').press('Home');
  await expect(inputs(page).first()).toContainText('Регламент.docx');
  await expect(rows(page).locator('.clip')).toHaveText(reordered);
});
test('a teammate sees a node moving, an unfinished wire, and its cancellation', async ({
  page,
  browser,
}) => {
  const other = await browser.newPage();
  await visit(page, 'First');
  await visit(other, 'Second');
  await page.getByText('Создать команду', { exact: true }).click();
  await page.getByLabel('Название команды').fill('Отдел');
  await page.getByRole('dialog').getByRole('button', { name: 'Создать', exact: true }).click();
  await page.getByText('Пригласить', { exact: true }).click();
  const link = await page.getByLabel('Ссылка-приглашение').inputValue();
  await page.keyboard.press('Escape');
  await other.getByText('Вступить в команду', { exact: true }).click();
  await other.getByLabel('Ссылка или код приглашения').fill(link);
  await other.getByLabel('Ссылка или код приглашения').press('Enter');
  await expect(other.getByRole('dialog')).not.toBeVisible();
  await page.getByText('Открыть пример', { exact: true }).click();
  await expect(page.locator('.react-flow__node')).toHaveCount(4);
  await other.reload();
  await other.getByText('Демонстрация', { exact: true }).first().click();
  const card = (p) => p.locator('.docnode').first();
  await expect(other.locator('.output')).toBeInViewport({ ratio: 0.99999 });
  const before = await card(other).boundingBox(),
    a = await card(page).boundingBox();
  await page.mouse.move(a.x + 72, a.y + 28);
  await page.mouse.down();
  await page.mouse.move(a.x + 166, a.y + 45, { steps: 10 });
  await expect.poll(async () => (await card(other).boundingBox()).x).toBeGreaterThan(before.x + 20);
  await page.mouse.up();
  await expect(page.locator('footer')).toContainText('Сохранено');
  const dot = await card(page).locator('.react-flow__handle-right').boundingBox();
  await page.mouse.move(dot.x + dot.width / 2, dot.y + dot.height / 2);
  await page.mouse.down();
  await page.mouse.move(dot.x + 55, dot.y + 20, { steps: 6 });
  await expect(other.locator('.remoteWire')).toHaveCount(1);
  await page.mouse.up();
  await expect(other.locator('.remoteWire')).toHaveCount(0);
  await page.getByText('Схема связей', { exact: true }).click();
  await other.getByText('Схема связей', { exact: true }).click();
  await page.mouse.move(365, 270);
  await expect(other.locator('.peer-cursor')).toHaveCount(1);
});

test('server uses its model, keeps edits on 503 and never sends browser settings', async ({ page }) => {
  await visit(page, 'ServerAI');
  await page.evaluate(() => {
    localStorage.settings = '{';
    localStorage.aiKey = 'test-unused-key';
  });
  await page.getByText('Открыть пример', { exact: true }).click();
  await expect(page.locator('.card.output')).toContainText('Итоговый документ');
  await expect(page.getByTitle('Настройки ИИ')).toContainText('не проверено');
  await page.route('**/api/test', (route) => route.fulfill({ json: { answer: 'Готово' } }));
  await page.getByTitle('Настройки ИИ').click();
  await expect(page.getByLabel('Ключ доступа')).toHaveCount(0);
  await page.getByRole('button', { name: 'Проверить подключение' }).click();
  await expect(page.getByText('Ответ модели · Готово')).toBeVisible();
  await page.getByRole('dialog').getByRole('button', { name: 'Сохранить', exact: true }).click();
  await expect(page.getByText('ИИ · подключён')).toBeVisible();
  let interrupted = 0;
  await page.route('**/api/projects/*', async (route) => {
    if (route.request().method() === 'PUT' && !interrupted++) {
      return route.fulfill({ status: 503, json: { detail: 'Временно недоступно' } });
    }
    return route.continue();
  });
  const edge = page.locator('.output .inrow button.clip').first();
  await edge.click();
  await page.getByRole('dialog').getByLabel('Правило', { exact: true }).selectOption('short');
  await page.getByRole('dialog').getByRole('button', { name: 'Сохранить', exact: true }).click();
  await expect.poll(() => interrupted, { timeout: 7000 }).toBeGreaterThanOrEqual(2);
  await expect(page.locator('footer')).toContainText('Сохранено');
  await page.reload();
  await edge.click();
  await expect(page.getByRole('dialog').getByLabel('Правило', { exact: true })).toHaveValue('short');
  await page.keyboard.press('Escape');
  await page.route('**/api/run', (route) => route.fulfill({ json: { id: 'test' } }));
  await page.getByText('Сформировать документ', { exact: true }).click();
  const started = page.waitForRequest('**/api/run');
  await page.getByRole('button', { name: 'Передать и запустить' }).click();
  const sent = (await started).postDataJSON();
  expect(sent.ai).toMatchObject({ provider: 'server', key: '', url: '' });
});

test('local editor retains its own AI settings', async ({ page }) => {
  await page.goto('http://127.0.0.1:18732/');
  await page.getByText('Открыть пример', { exact: true }).click();
  await page.getByTitle('Настройки ИИ').click();
  await expect(page.getByLabel('Ключ доступа')).toBeVisible();
  await expect(page.getByLabel('Адрес службы ИИ')).toBeVisible();
});

test('DeepSeek on an HTTP LAN uses a fresh encrypted key for models, test and run', async ({
  page,
  baseURL,
}) => {
  const origin = 'http://docproc.test';
  const secret = 'fake-personal-key-for-LAN';
  const actions = [];
  const recipients = new Set();
  await page.route(origin + '/**', async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    expect(req.postData() || '').not.toContain(secret);
    if (['/api/models', '/api/test', '/api/run'].includes(path)) {
      const body = req.postDataJSON();
      const cfg = body.ai || body;
      expect(cfg.key).toBeUndefined();
      expect(cfg.provider).toBe('personal');
      expect(cfg.url).toBe('https://api.deepseek.com/v1');
      expect(cfg.model).toBe('deepseek-flash');
      expect(cfg.key_box.ciphertext).toBeTruthy();
      recipients.add(cfg.key_box.recipient);
      actions.push(path);
      return route.fulfill({
        json:
          path === '/api/models'
            ? ['deepseek-flash', 'deepseek-v4-pro']
            : path === '/api/test'
              ? { answer: 'Готово' }
              : { id: 'test' },
      });
    }
    const url = req.url().replace(origin, baseURL);
    const headers = { ...req.headers(), origin: baseURL, host: new URL(baseURL).host };
    const response = await route.fetch({ url, headers });
    await route.fulfill({ response });
  });
  await visit(page, 'Lan', origin + '/');
  await page.getByText('Открыть пример', { exact: true }).click();
  await expect(page.locator('.card.output')).toBeVisible();
  expect(await page.evaluate(() => window.isSecureContext)).toBe(false);
  await page.getByTitle('Настройки ИИ').click();
  const dialog = page.getByRole('dialog');
  await dialog.locator('select').first().selectOption({ label: 'DeepSeek' });
  await expect(dialog.getByLabel('Модель', { exact: true })).toHaveValue('deepseek-flash');
  await expect(dialog.getByText('Проверить подключение')).toBeDisabled();
  await dialog.getByLabel('Ключ доступа').fill(secret);
  await dialog.getByText('Список моделей').click();
  await expect(dialog.getByLabel('Доступные модели')).toBeVisible();
  await dialog.getByText('Проверить подключение').click();
  await expect(dialog.getByText('Ответ модели · Готово')).toBeVisible();
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Сохранить', exact: true }).click();
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain(secret);
  await page.locator('.output .inrow button.clip').first().click();
  await dialog.getByLabel('Правило', { exact: true }).selectOption('short');
  await dialog.getByRole('button', { name: 'Сохранить', exact: true }).click();
  await page.getByText('Сформировать документ', { exact: true }).click();
  await page.getByRole('button', { name: 'Передать и запустить' }).click();
  await expect.poll(() => actions).toEqual(['/api/models', '/api/test', '/api/run']);
  expect(recipients.size).toBe(3);
});
