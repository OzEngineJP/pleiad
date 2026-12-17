import '../lib/source-read-guard.cjs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM });
try {
  const page = await browser.newPage();
  for (const file of ['tokens.css', 'controls/base.css', 'style.css', 'context.css']) {
    await page.addStyleTag({ path: fileURLToPath(new URL(`../../web/${file}`, import.meta.url)) });
  }
  for (const width of [1280, 700]) {
    await page.setViewportSize({ width, height: 800 });
    for (const theme of ['light', 'dark']) {
      await page.evaluate(theme => {
        const root = document.documentElement;
        root.dataset.theme = theme;
        const style = getComputedStyle(root);
        // 状態ごとに別のボタンを作り、切り替えアニメーションの途中の色を拾わない。
        function switchColors(checked) {
          const button = document.createElement('button');
          button.type = 'button';
          button.className = 'cx-sw';
          button.setAttribute('role', 'switch');
          button.setAttribute('aria-checked', String(checked));
          document.body.append(button);
          const track = getComputedStyle(button).backgroundColor;
          const thumb = getComputedStyle(button, '::after').backgroundColor;
          button.remove();
          return { track, thumb };
        }
        const on = switchColors(true);
        const off = switchColors(false);
        const colors = {
          'オンのトラック': on.track, 'オンの丸': on.thumb,
          'オフのトラック': off.track, 'オフの丸': off.thumb,
        };
        // 色の表記に依存せず、ブラウザーで不透明な sRGB の各成分を得る。
        const ctx = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true });
        ctx.globalCompositeOperation = 'copy';
        function luminance(name) {
          ctx.fillStyle = 'transparent';
          ctx.fillStyle = colors[name] ?? style.getPropertyValue(name);
          ctx.fillRect(0, 0, 1, 1);
          const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
          if (a !== 255) throw new Error('不透明な色が必要です: ' + name);
          function linear(value) {
            const c = value / 255;
            return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
          }
          return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
        }

        function checkContrast(foreground, background, minimum = 3) {
          const a = luminance(foreground);
          const b = luminance(background);
          const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
          if (ratio < minimum) throw new Error(`${innerWidth}px ${theme} ${foreground} と ${background} は ${minimum}:1 以上（実測 ${ratio.toFixed(3)}）`);
        }

        for (const surface of ['--surface-paper', '--surface-0', '--surface-1', '--surface-2', '--surface-3']) {
          checkContrast('--ink-weak', surface, 4.5);
          checkContrast('--fill-checkbox-off', surface);
          checkContrast('--fill-checkbox-on', surface);
          if (theme === 'light') checkContrast('オンのトラック', surface);
        }
        checkContrast('--on-fill', '--fill-checkbox-on');
        // スイッチの状態はライトでは塗りの差、ダークでは丸の位置で示す。
        checkContrast('オンの丸', 'オンのトラック');
        if (theme === 'light') checkContrast('オンのトラック', 'オフのトラック');
        else checkContrast('オフの丸', 'オフのトラック');
      }, theme);
      console.log(`PASS: ${width}px ${theme}`);
    }
  }
} finally {
  await browser.close();
}
