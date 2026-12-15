import { readFileSync } from 'node:fs';
import { generateDesignTokens } from '../../scripts/generate-design-tokens.mjs';

export const name = 'design-tokens';
export const title = '配布用のデザイントークンは一つの CSS から生成する';

// WCAG の相対輝度。入力は生成済みの不透明な sRGB 色。
function luminance(hex) {
  if (!/^#[\da-f]{6}$/i.test(hex)) throw new Error('6 桁の色が必要です: ' + hex);
  const [r, g, b] = hex.slice(1).match(/../g).map(pair => {
    const c = parseInt(pair, 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export default function (t) {
  generateDesignTokens({ check: true });
  const tokens = JSON.parse(readFileSync(new URL('../../packages/design-tokens/tokens.json', import.meta.url), 'utf8'));
  t.ok('既定とダークの配色を CSS と同じ形式で持つ',
    tokens.default['--surface-paper'] === '#ffffff' && tokens.dark['--surface-paper'] === '#1b1c23'
    && tokens.dark['--shadow'] === 'rgba(0,0,0,.5)');
  t.ok('別名を解決し、間隔・角丸・時間の単位を保つ',
    tokens.default['--fs-body'] === '14px' && tokens.dark['--sp-4'] === '16px'
    && tokens.default['--r-pill'] === '999px' && tokens.dark['--spring-smooth-response'] === '.45s');

  for (const theme of ['default', 'dark']) {
    const colors = tokens[theme];
    function checkContrast(foreground, background, minimum = 3) {
      const a = luminance(colors[foreground]);
      const b = luminance(colors[background]);
      const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      t.ok(`${theme} ${foreground} と ${background} は ${minimum}:1 以上（実測 ${ratio.toFixed(3)}）`, ratio >= minimum);
    }

    for (const surface of ['--surface-paper', '--surface-0', '--surface-1', '--surface-2', '--surface-3']) {
      checkContrast('--ink-weak', surface, 4.5);
      checkContrast('--fill-checkbox-off', surface);
      checkContrast('--fill-checkbox-on', surface);
      if (theme === 'default') checkContrast('--fill-primary', surface);
    }
    checkContrast('--on-fill', '--fill-checkbox-on');
    // スイッチの状態はライトでは塗りの差、ダークでは丸の位置で示す。
    checkContrast('--on-fill', '--fill-primary');
    if (theme === 'default') checkContrast('--fill-primary', '--fill-off');
    else checkContrast('--on-fill', '--fill-off');
  }
}
