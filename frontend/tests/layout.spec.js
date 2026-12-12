import { test, expect } from '@playwright/test';

for (const shared of [false, true])
  test(
    shared
      ? 'direct and transformed copies of one block pass on the correct side'
      : 'alignment keeps ordered inputs, avoids crossed cables and clears intervening cards',
    async ({ page }) => {
      await page.goto('http://127.0.0.1:18732/');
      await page.getByText('Новый проект', { exact: true }).click();
      await page.getByLabel('Название проекта').fill('Проверка выравнивания');
      await page.getByLabel('Название проекта').press('Enter');
      const blocks = ['Назначение системы', 'Требования к компьютеру', 'Режимы работы', 'Надёжность'];
      const nodes = blocks.map((title, index) => ({
        id: 's' + index,
        title,
        index,
        source: 1,
        kind: 'block',
        x: 10,
        y: index * 180,
      }));
      nodes.push(
        { id: 'a', kind: 'transform', rule: 'short', x: 390, y: 80 },
        { id: 'b', kind: 'transform', rule: 'custom', instruction: 'Сохрани все даты', x: 390, y: 460 },
      );
      const links = shared
        ? [
            ['s0', 'b'],
            ['b', 'output'],
            ['s0', 'output'],
          ]
        : [
            ['s0', 'b'],
            ['s3', 'a'],
            ['s1', 'a'],
            ['a', 'output'],
            ['s2', 'output'],
            ['b', 'output'],
          ];
      const sections = ['Введение', 'Условия запуска', 'Проверка', 'Восстановление'];
      let dest = 0;
      const edges = links.map(([source, target], i) => ({
        source,
        target,
        id: 'e' + i,
        rule: 'direct',
        section:
          target === 'output'
            ? { title: sections[shared ? dest : 0], index: shared ? dest++ : 0 }
            : null,
      }));
      const graph = {
        name: 'Ветки',
        version: 2,
        mode: 'template',
        count: 1,
        nodes,
        edges,
        x: 780,
        y: 40,
      };
      await page.getByLabel('Файл схемы').setInputFiles({
        name: 'Ветки.json',
        mimeType: 'application/json',
        buffer: Buffer.from(JSON.stringify(graph)),
      });
      await expect(page.locator('.waiting')).toBeVisible();
      await page.getByLabel('Итоговый файл').setInputFiles('static/samples/Руководство.docx');
      await page.getByLabel('Исходные файлы').setInputFiles('static/samples/Техническое задание.docx');
      const paths = page.locator('.react-flow__edge-path');
      await expect(paths).toHaveCount(edges.length);
      const rows = page.locator('.output .inrow .clip');
      const before = await rows.allTextContents();
      async function align() {
        await page.getByText('Выровнять', { exact: true }).click();
        await expect
          .poll(() =>
            paths.evaluateAll((paths) => {
              const cards = [...document.querySelectorAll('.react-flow__node')].map((n) =>
                n.getBoundingClientRect(),
              );
              const lines = paths.map((path) => {
                const length = path.getTotalLength(),
                  matrix = path.getScreenCTM();
                return Array.from({ length: 81 }, (_, i) =>
                  path.getPointAtLength((length * i) / 80).matrixTransform(matrix),
                );
              });
              const orient = (a, b, c) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
              for (const [i, line] of lines.entries()) {
                if (line.at(-1).x <= line[0].x) return 'backwards';
                for (const [k, a] of line.entries()) {
                  if (
                    cards.some(
                      (r) =>
                        a.x > r.left + 1 && a.x < r.right - 1 && a.y > r.top + 1 && a.y < r.bottom - 1,
                    )
                  )
                    return 'card';
                  if (!k) continue;
                  const b = line[k - 1];
                  for (let j = 0; j < i; j++)
                    for (let m = 1; m < lines[j].length; m++) {
                      const c = lines[j][m - 1],
                        d = lines[j][m];
                      if (orient(a, b, c) * orient(a, b, d) < 0 && orient(c, d, a) * orient(c, d, b) < 0)
                        return 'crossing';
                    }
                }
              }
              return 'clear';
            }),
          )
          .toBe('clear');
      }
      await align();
      await expect(rows).toHaveText(before);
      await page.locator('.output .order-grip').last().press('Home');
      const reordered = shared ? before : [before.at(-1), ...before.slice(0, -1)];
      await expect(rows).toHaveText(reordered);
      await align();
      await expect(rows).toHaveText(reordered);
      await expect(page.locator('footer')).toContainText('Сохранено');
      // Wait until the animated fit has finished before checking the viewport.
      await page.waitForFunction(async () => {
        const view = document.querySelector('.react-flow__viewport');
        const before = view.style.transform;
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        return before === view.style.transform;
      });
      const cards = page.locator('.react-flow__node');
      for (const card of await cards.all()) await expect(card).toBeInViewport({ ratio: 0.99 });
      // A direct wire can pass above the topmost card, underneath the floating toolbar.
      const toolbarBottom = await page
        .locator('.floatbar')
        .evaluate((el) => el.getBoundingClientRect().bottom);
      const contentTop = await page
        .locator('.react-flow__node, .react-flow__edge-path')
        .evaluateAll((items) => Math.min(...items.map((item) => item.getBoundingClientRect().top)));
      expect(contentTop).toBeGreaterThan(toolbarBottom);
      await page.screenshot({ path: test.info().outputPath('aligned.png'), animations: 'disabled' });
    },
  );
