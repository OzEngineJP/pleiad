// web/setting-shows.generated.mjs（core/ops の defineSetting の shows の写し）を作る。web/ は core/ の定義を読めないので写して持つ。
// 生成ファイルは編集元と同じコミットに含める。
// 使い方: node scripts/generate-setting-shows.mjs（--check は古ければ失敗する。tests/unit/setting-shows.mjs が同じ確認をする）
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const target = new URL('../web/setting-shows.generated.mjs', import.meta.url);
const banner = '// 生成ファイル。直さない。node scripts/generate-setting-shows.mjs で、core/ops の defineSetting の shows から作る。\n';
const words = list => `[${list.map(word => `'${word}'`).join(', ')}]`;

/** 生成する中身（試験からも使う） */
export async function settingShowsSource() {
  // registry の読み込みは重いので、必要になるまで読まない
  const { registry } = await import('../core/ops/index.mjs');
  const lines = [...registry.settings].sort((a, b) => (a.key < b.key ? -1 : 1))
    .map(({ key, shows }) => `  '${key}': { screens: ${words(shows.screens)}, hosts: ${words(shows.hosts)} },`);
  return `${banner}export const SETTING_SHOWS = {\n${lines.join('\n')}\n};\n`;
}

export async function generateSettingShows({ check = false } = {}) {
  const source = await settingShowsSource();
  const path = fileURLToPath(target);
  const current = existsSync(path) ? readFileSync(path, 'utf8').replace(/\r\n/g, '\n') : null;
  if (current === source) return false;
  if (check) throw new Error('web/setting-shows.generated.mjs is out of date. Run node scripts/generate-setting-shows.mjs.');
  writeFileSync(path, source);
  return true;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const changed = await generateSettingShows({ check: process.argv.includes('--check') });
  console.log(changed ? 'updated web/setting-shows.generated.mjs' : 'web/setting-shows.generated.mjs is up to date');
}
