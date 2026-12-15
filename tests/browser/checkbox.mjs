import '../lib/source-read-guard.cjs';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { fileURLToPath } from 'node:url';

const root = new URL('../../', import.meta.url);
const assets = {
  '/checkbox.mjs': ['web/controls/checkbox.mjs', 'text/javascript'],
  '/checkbox.css': ['web/controls/checkbox.css', 'text/css'],
  '/tokens.css': ['packages/design-tokens/tokens.css', 'text/css'],
};
const document = `<!doctype html><link rel="stylesheet" href="/tokens.css">
<link rel="stylesheet" href="/checkbox.css">
<form><label class="ui-checkbox-label" for="main"><span>Share page</span></label>
<label for="disabled">Disabled choice</label><p id="details">Applies to this page</p></form>
<script type="module">
  import { createCheckbox } from './checkbox.mjs';
  const input = createCheckbox({ id: 'main', name: 'share', value: 'yes', indeterminate: true });
  input.setAttribute('aria-describedby', 'details');
  document.querySelector('label').prepend(input);
  document.querySelector('form').append(createCheckbox({ id: 'disabled', disabled: true }));
</script>`;

function luminance(cssColor) {
  const rgb = cssColor.match(/\d+/g).map(channel => Number(channel) / 255);
  return rgb.reduce((sum, channel, index) => {
    const linear = channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4;
    return sum + linear * [.2126, .7152, .0722][index];
  }, 0);
}

function contrast(a, b) {
  const [dark, light] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (light + .05) / (dark + .05);
}

const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM });
try {
  const page = await browser.newPage({ colorScheme: 'light', viewport: { width: 1000, height: 700 } });
  await page.route('https://checkbox.test/**', route => {
    const asset = assets[new URL(route.request().url()).pathname];
    return asset ? route.fulfill({ path: fileURLToPath(new URL(asset[0], root)), contentType: asset[1] })
      : route.fulfill({ body: document, contentType: 'text/html' });
  });
  await page.goto('https://checkbox.test/');
  const input = page.getByRole('checkbox', { name: 'Share page' });
  assert.match(await input.ariaSnapshot(), /checkbox "Share page" \[checked=mixed\]/);
  assert.match(await page.getByRole('checkbox', { name: 'Disabled choice' }).ariaSnapshot(), /\[disabled\]/);
  await page.keyboard.press('Tab');
  assert.equal(await input.evaluate(node => node.matches(':focus-visible')), true);
  assert.equal(await input.evaluate(node => getComputedStyle(node, '::before').outlineWidth), '2px');
  assert.equal(await input.evaluate(node => getComputedStyle(node, '::after').height), '2px');
  await page.keyboard.press('Space');
  assert.equal(await input.isChecked(), true);
  assert.equal(await input.evaluate(node => node.indeterminate), false);
  assert.notEqual(await input.evaluate(node => getComputedStyle(node, '::after').clipPath), 'none');
  await page.getByText('Share page', { exact: true }).click();
  assert.equal(await input.isChecked(), false);
  assert.equal(await input.evaluate(node => node.offsetWidth), 30);
  await page.setViewportSize({ width: 600, height: 700 });
  assert.equal(await input.evaluate(node => node.offsetWidth), 44);

  for (const theme of ['light', 'dark']) {
    const colors = await input.evaluate((node, theme) => {
      document.documentElement.dataset.theme = theme;
      const probe = document.createElement('span');
      document.body.append(probe);
      const color = token => {
        probe.style.color = 'var(--' + token + ')';
        return getComputedStyle(probe).color;
      };
      const box = () => getComputedStyle(node, '::before').backgroundColor;
      const off = box();
      node.checked = true;
      const on = box();
      node.checked = false;
      return { off, on, mark: color('on-fill'), focus: color('line-blue'),
        surfaces: ['paper', '0', '1', '2', '3'].map(surface => color('surface-' + surface)) };
    }, theme);
    const ratios = [colors.off, colors.on, colors.focus].map(color =>
      Math.min(...colors.surfaces.map(surface => contrast(color, surface))));
    ratios.push(contrast(colors.on, colors.mark));
    assert.ok(ratios.every(ratio => ratio >= 3));
    console.log(theme + ' off / on / focus / mark: ' + ratios.map(ratio => ratio.toFixed(2)).join(' / '));
  }

  await page.emulateMedia({ forcedColors: 'active' });
  assert.equal(await input.evaluate(node => getComputedStyle(node).appearance), 'auto');
  console.log('Checkbox keyboard, labels, accessibility and appearance passed');
} finally {
  await browser.close();
}
