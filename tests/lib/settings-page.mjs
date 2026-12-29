/**
 * 設定の画面で、左の列の行（id は web/frame-settings.mjs のページの ID）を押し、要ればそのタブも開く。設定の画面は開いておく。
 * 狭い画面では、左の列の引き出しを開いてから押す（行を押すと引き出しは閉じる）
 */
export async function openSettingsPage(page, id, tab) {
  const opener = page.locator('#settingsOpener');
  if (await opener.isVisible() && await opener.getAttribute('aria-expanded') === 'false') await opener.click();
  await page.locator(`#${id}Tab`).click();
  await page.locator(`#${id}Panel`).waitFor({ state: 'visible' });
  if (!tab) return;
  await page.locator(`#${id}Panel-tab-${tab}`).click();
  await page.locator(`#${id}Panel[data-tab="${tab}"]`).waitFor({ state: 'visible' });
}
