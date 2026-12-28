import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { replay } from '../src/engine/replay.ts';
import type { ReplayDocument } from '../src/engine/types.ts';

test('export waits for an outstanding action, then downloads without a worker round trip', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.getByTestId('committed')).toHaveText('02');
  const exportButton = page.getByRole('button', { name: '导出实验' });
  // Hold one actual worker request. No asynchronous export request may be
  // issued: the browser must download from the confirmed replay in the click.
  await page.evaluate(() => {
    const w = window as Window & { releaseAction?: () => void };
    Worker.prototype.postMessage = new Proxy(Worker.prototype.postMessage, {
      apply(target, receiver, args) {
        if (args[0]?.type === 'act' && !w.releaseAction) {
          w.releaseAction = () => Reflect.apply(target, receiver, args);
        } else if (args[0]?.type === 'export') {
          throw new Error('Download must not await a worker message');
        } else Reflect.apply(target, receiver, args);
      },
    });
  });
  await page.getByLabel('单步推进100毫秒').click();
  await expect(exportButton).toBeDisabled();
  await page.evaluate(() => (window as Window & { releaseAction?: () => void }).releaseAction!());
  await expect(page.getByTestId('clock')).toHaveText('2.30s');
  await expect(exportButton).toBeEnabled();
  const downloading = page.waitForEvent('download');
  await exportButton.click();
  const downloaded = await downloading;
  expect(downloaded.suggestedFilename()).toBe('quorum-seed-7.json');
  expect(await downloaded.failure()).toBeNull();
  const saved: ReplayDocument = JSON.parse(await readFile((await downloaded.path())!, 'utf8'));
  expect(saved.actions.at(-1)).toEqual({ type: 'advance', ms: 100 });
  expect(replay(saved).snapshot().now).toBe(2300);
  await page.getByRole('button', { name: '重置' }).click();
  await expect(page.getByTestId('clock')).toHaveText('2.20s');
  await page.getByLabel('导入实验文件').setInputFiles((await downloaded.path())!);
  await expect(page.getByTestId('clock')).toHaveText('2.30s');
});

test('native section links and action navigation do not animate programmatic scrolls', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.getByTestId('committed')).toHaveText('02');
  // A global smooth-scroll policy makes WebKit's click-driven scrolling race
  // against the moving viewport. Keep native section links and instant scrolling.
  await expect(page.locator('html')).toHaveCSS('scroll-behavior', 'auto');
  await page.getByRole('link', { name: /消息调度与取证/ }).click();
  await expect(page).toHaveURL(/#workbench$/);
  const exportButton = page.getByRole('button', { name: '导出实验' });
  const downloading = page.waitForEvent('download');
  await exportButton.click();
  expect(await (await downloading).failure()).toBeNull();
});
