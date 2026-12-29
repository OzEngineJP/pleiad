// 設定の項目の出し分け。設定の行は欄（画面・ホスト）のある設定か項目を指し、欄の写しは定義と同じで、判定は shows() の 1 つ。
// 検査の本体は tests/lint-setting-shows.mjs（node tests/lint-setting-shows.mjs でも回せる）。自己診断も一緒に回す。
import { z } from 'zod';
import { lintRepo, selftest } from '../lint-setting-shows.mjs';
import { defineSetting } from '../../core/ops/registry.mjs';
import { registry } from '../../core/ops/index.mjs';
import { hostKindOf, shows } from '../../web/setting-shows.mjs';

export const name = 'setting-shows';
// web/setting-shows.generated.mjs（写し）と比べる。本文に写しの名前が出ないので、名乗る（tests/lib/runner-plan.mjs の TRAITS）
export const traits = ['snapshot'];
export const title = '設定の項目の出し分け: 行は欄のある設定・項目を指し、画面とホストの種類で shows() が決める';

export default async function (t) {
  const lines = [];
  t.ok('lint の自己診断が通る（欄を指さない行・欄の無い名前を見つける）', selftest((l) => lines.push(l)) === 0, lines.filter((l) => l.startsWith('FAIL')).join(' / '));
  const { problems } = await lintRepo();
  for (const p of problems.slice(0, 30)) t.note(`${p.file}${p.line ? ':' + p.line : ''}  [${p.rule}]  ${p.message}`);
  t.ok('設定の行は欄を指し、写しは定義と同じ', problems.length === 0, problems.length ? `${problems.length} 件（node tests/lint-setting-shows.mjs で全部）` : '');

  const def = (extra) => ({ key: 'planted', summary: 'agent:settings.planted', risk: 'read', schema: z.string(), default: '', read: () => '', sync: false, ...extra });
  const rejects = (shape) => { try { defineSetting(def(shape)); return false; } catch (error) { return /shows/.test(error.message); } };
  t.ok('shows の無い・壊れた設定は定義の時点で落ちる', rejects({}) && rejects({ shows: { screens: ['desktop'] } })
    && rejects({ shows: { screens: ['desktop'], hosts: [] } }) && rejects({ shows: { screens: ['tablet'], hosts: ['pc'] } }));
  t.ok('正しい shows は通る', !rejects({ shows: { screens: ['desktop'], hosts: ['pc'] } }));

  const listed = await registry.get('settings.list');
  t.ok('settings.list の答えの形に shows は足していない', !JSON.stringify(Object.keys(listed.output.shape.settings.element.shape)).includes('shows'));

  const cloud = { screen: 'browser', host: 'cloud' };
  t.ok('クラウドでは PC にしか対象の無い設定を出さない', !shows('computerUse', cloud) && !shows('chromeIdleCloseMinutes', cloud) && !shows('account', cloud));
  t.ok('ブラウザー版でも PC につなげば出る', shows('computerUse', { screen: 'browser', host: 'pc' }) && shows('mcp.browserLogin', { screen: 'browser', host: 'pc' }));

  t.ok('ホストの種類: ブラウザー版は Plus の状態（ホストが分かる前もクラウド）、PC の窓は hostCapabilities で決まる',
    hostKindOf({ host: { kind: 'cloud' }, state: 'cloud-stopped' }, null) === 'cloud'
    && hostKindOf({ state: 'cloud-stopped' }, null) === 'cloud'
    && hostKindOf({ state: 'idle' }, null) === 'cloud' && hostKindOf({ state: 'loading-hosts' }, {}) === 'cloud'
    && hostKindOf({ host: { kind: 'pc' } }, { hostKind: 'cloud' }) === 'pc'
    && hostKindOf(undefined, { hostKind: 'cloud' }) === 'cloud'
    && hostKindOf(undefined, {}) === 'pc' && hostKindOf(undefined, null) === 'pc');
}
