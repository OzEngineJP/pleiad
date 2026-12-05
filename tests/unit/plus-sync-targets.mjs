// 同期で運ぶもの（core/plus/sync/targets.mjs・settings.mjs）。論理名と実体の対応・入れないもの・1MB・リンク・
// 前の版だけが運んでいた置き場（~/.claude/skills・~/.agents/skills・全体の指示ファイル）を読まない・書かない・消さないこと・
// 設定はアカウントの範囲に置けるものの、アカウントの層の値だけを運ぶこと。LLM もネットワークも使わない。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createSyncTargets, parseLogicalPath, skippedName, ITEM_LIMIT_BYTES, SKILL_SOURCES } from '../../core/plus/sync/targets.mjs';
import { createSyncSettings, syncedSetting } from '../../core/plus/sync/settings.mjs';
import { registry } from '../../core/ops/index.mjs';
import { SETTING_SCOPES } from '../../core/settings-scope.mjs';

export const name = 'plus-sync-targets';
export const title = '同期で運ぶもの: 設定と Pleiad の skill だけ・前の版の置き場は読まず消さない・入れないもの・1MB・リンク・アカウントの層の設定だけ';

export default async function (t) {
  const tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ps-tg-')));
  const put = async (file, data) => { await fs.mkdir(path.dirname(file), { recursive: true }); await fs.writeFile(file, data); };
  const exists = p => fs.stat(p).then(() => true, () => false);
  try {
    const home = path.join(tmp, 'home'), data = path.join(tmp, 'data');

    // ---- 置き場は <data>/skills だけ
    const tg = createSyncTargets({ dataDir: data });
    const sk = tg.skillRoots;
    t.ok('運ぶ skill の置き場は Pleiad の skill（<data>/skills）だけ',
      JSON.stringify(SKILL_SOURCES) === '["pleiad"]' && JSON.stringify(Object.keys(sk)) === '["pleiad"]' && sk.pleiad === path.join(data, 'skills'));
    t.ok('fs.watch も <data>/skills だけ', JSON.stringify(tg.watchPlan()) === JSON.stringify([{ dir: path.join(data, 'skills'), recursive: true, name: null }]));
    t.ok('論理名 → 手元のファイル', tg.localFile('skills/pleiad/a/SKILL.md') === path.join(sk.pleiad, 'a', 'SKILL.md') && tg.localFile('settings/locale') === null);

    // ---- 前の版だけが運んでいた置き場: 読まない・受けない・消さない
    const claudeSkill = path.join(home, '.claude', 'skills', 'demo', 'SKILL.md');
    const agentsSkill = path.join(home, '.agents', 'skills', 'other', 'SKILL.md');
    const claudeMd = path.join(home, '.claude', 'CLAUDE.md');
    for (const [f, text] of [[claudeSkill, 'claude skill'], [agentsSkill, 'agents skill'], [claudeMd, 'instructions']]) await put(f, text);
    const OLD = ['skills/claude/demo/SKILL.md', 'skills/agents/other/SKILL.md', 'instructions/claude', 'instructions/codex', 'instructions/gemini'];
    for (const logical of OLD) {
      t.ok(`前の版の論理名を読まない・運ばない（${logical}）`, parseLogicalPath(logical) === null && !tg.carried(logical) && tg.localFile(logical) === null);
      t.ok(`前の版の論理名には書かない（${logical}）`, !(await tg.write(logical, Buffer.from('from another PC'), 0)));
      t.ok(`前の版の論理名を消さない（${logical}）`, !(await tg.remove(logical)));
    }
    t.ok('~/.claude/skills・~/.agents/skills・CLAUDE.md はそのまま',
      (await fs.readFile(claudeSkill, 'utf8')) === 'claude skill' && (await fs.readFile(agentsSkill, 'utf8')) === 'agents skill' && (await fs.readFile(claudeMd, 'utf8')) === 'instructions');

    // ---- 運ぶもの・入れないもの
    const crlfBom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('---\r\nname: demo\r\n---\r\n本文\r\n', 'utf8')]);
    await put(path.join(sk.pleiad, 'demo', 'SKILL.md'), crlfBom);
    await put(path.join(sk.pleiad, 'demo', 'scripts', 'run.py'), 'print(1)\n');
    await put(path.join(sk.pleiad, 'mine', 'SKILL.md'), 'pleiad skill');
    const excluded = [
      'demo/.env', 'demo/.env.local', 'demo/my-secret.txt', 'demo/SECRETS.md', 'demo/api-keys.json', 'demo/claude-accounts.json', 'demo/compat-endpoints.json',
      'demo/context-scans.json', 'demo/.git/config', 'demo/node_modules/x/index.js', 'demo/__pycache__/a.pyc', 'demo/logs/today.txt', 'demo/run.log',
      'demo/backups/old.md', 'demo/SKILL.md.bak', 'demo/context-snapshots/s.json', 'demo/handoff-123.json', 'demo/pleiad.db', 'demo/pleiad.db-wal',
    ];
    for (const rel of excluded) await put(path.join(sk.pleiad, ...rel.split('/')), 'must not travel');
    await put(path.join(sk.pleiad, 'demo', 'big.bin'), Buffer.alloc(ITEM_LIMIT_BYTES + 1, 1));
    await put(path.join(sk.pleiad, 'demo', 'edge.bin'), Buffer.alloc(ITEM_LIMIT_BYTES, 2));
    // <data> の直下の秘密の置き場（秘密情報と変数・Plus の鍵）は skill の置き場の外なので読まない
    for (const f of ['secrets.json', 'secret-values.json', 'plus-secrets.json', 'api-key-secrets.json', 'mcp-secrets.json']) await put(path.join(data, f), 'outside');

    const got = await tg.scan();
    const keys = [...got.keys()].sort();
    t.ok('Pleiad の skill を論理名で読む', ['skills/pleiad/demo/SKILL.md', 'skills/pleiad/demo/scripts/run.py', 'skills/pleiad/mine/SKILL.md'].every(k => got.has(k)), keys.join('\n'));
    t.ok('読むのは skills/pleiad/ だけ（~/.claude・~/.agents・指示ファイルは読まない）', keys.every(k => k.startsWith('skills/pleiad/')), keys.join('\n'));
    t.ok('中身はバイト列のまま（BOM・CRLF を変えない）', got.get('skills/pleiad/demo/SKILL.md').content.equals(crlfBom));
    const leaked = keys.filter(k => excluded.some(rel => k === `skills/pleiad/${rel}`) || /secret|\.env|api-keys|node_modules|\.git\/|\.log$|\.bak$|pleiad\.db|handoff-|backups|context-/i.test(k));
    t.ok('秘密の名前・.env・.git・node_modules・__pycache__・ログ・バックアップ・文脈のキャッシュ・DB を入れない', leaked.length === 0, leaked.join());
    const allContent = Buffer.concat([...got.values()].map(v => v.content)).toString('latin1');
    t.ok('入れないファイル・<data> の直下・前の版の置き場の中身は 1 つも読まない',
      !allContent.includes('must not travel') && !allContent.includes('outside') && !allContent.includes('claude skill') && !allContent.includes('instructions'));
    t.ok('1MB を超えるファイルは運ばない（ちょうど 1MB は運ぶ）', !got.has('skills/pleiad/demo/big.bin') && got.get('skills/pleiad/demo/edge.bin')?.content.length === ITEM_LIMIT_BYTES);
    for (const n of ['secret-values.json', 'secrets.json', 'plus-secrets.json', 'Secret.md', '.env', '.env.production', 'api-keys.json', 'x.log', 'a.bak', 'pleiad.db-shm', 'handoff-1.json', 'node_modules', '.git']) {
      t.ok(`skippedName(${n})`, skippedName(n) === true);
    }
    t.ok('ふつうの名前は運ぶ', ['SKILL.md', 'run.py', 'README.md', 'secretary'.replace('secret', 'sec-ret')].every(n => !skippedName(n)));

    // ---- 論理名の形
    for (const bad of ['', '/abs', 'skills/pleiad', 'skills/pleiad/../x', 'skills\\pleiad\\x', 'skills/other/x', 'skills/pleiad/.env', 'skills/pleiad/a/secret.txt',
      'skills/pleiad/con', 'skills/pleiad/a:b', 'skills/pleiad/trail.', 'instructions/opencode', 'instructions/claude/x', 'settings/../x', 'settings/a/b', 'settings/Upper', 'other/x']) {
      t.ok(`形の違う論理名を読まない（${JSON.stringify(bad)}）`, parseLogicalPath(bad) === null && !tg.carried(bad));
    }
    t.ok('正しい論理名を読む', parseLogicalPath('settings/composer.historyRecall')?.key === 'composer.historyRecall'
      && parseLogicalPath('skills/pleiad/a/b.md')?.rel.join('/') === 'a/b.md' && tg.carried('skills/pleiad/a/b.md'));
    t.ok('設定の口が無ければ settings/<key> は運ばない', !tg.carried('settings/locale'));

    // ---- 書く・消す
    const written = Buffer.from('a\r\nb\né', 'latin1');
    t.ok('受けた中身を書ける', await tg.write('skills/pleiad/new/deep/f.md', written, '2026-02-03T04:05:06.000Z'));
    const back = await fs.readFile(path.join(sk.pleiad, 'new', 'deep', 'f.md'));
    const st = await fs.stat(path.join(sk.pleiad, 'new', 'deep', 'f.md'));
    t.ok('書いた中身は同じバイト列、mtime は受けた時刻', back.equals(written) && Math.abs(st.mtimeMs - Date.parse('2026-02-03T04:05:06.000Z')) < 2000);
    t.ok('形の違う論理名には書かない', !(await tg.write('skills/pleiad/../escape.md', written, 0)) && !(await tg.write('skills/pleiad/.env', written, 0)));
    t.ok('1MB を超える中身は書かない', !(await tg.write('skills/pleiad/big.bin', Buffer.alloc(ITEM_LIMIT_BYTES + 1), 0)));
    t.ok('消せる（空のフォルダーは置き場の根の手前まで畳む）', await tg.remove('skills/pleiad/new/deep/f.md')
      && !(await exists(path.join(sk.pleiad, 'new'))) && (await exists(sk.pleiad)));

    // ---- リンク（Windows は junction、ほかは symlink）
    const outside = path.join(tmp, 'outside');
    await put(path.join(outside, 'SKILL.md'), 'outside skill');
    await put(path.join(outside, 'file.md'), 'outside file');
    const linkDir = path.join(sk.pleiad, 'linked');
    await fs.symlink(outside, linkDir, process.platform === 'win32' ? 'junction' : 'dir');
    let fileLink = false;
    try { await fs.symlink(path.join(outside, 'file.md'), path.join(sk.pleiad, 'mine', 'link.md'), 'file'); fileLink = true; } catch {}
    const linkedScan = await tg.scan();
    t.ok('リンクのフォルダー（junction・symlink）とその先は運ばない', ![...linkedScan.keys()].some(k => k.startsWith('skills/pleiad/linked/')));
    if (fileLink) t.ok('ファイルの symlink は運ばない', !linkedScan.has('skills/pleiad/mine/link.md'));
    const logs = [];
    const tgLog = createSyncTargets({ dataDir: data, log: l => logs.push(l) });
    t.ok('リンクの先へは書かない（ログに残す）', !(await tgLog.write('skills/pleiad/linked/SKILL.md', Buffer.from('overwrite'), 0))
      && (await fs.readFile(path.join(outside, 'SKILL.md'), 'utf8')) === 'outside skill' && logs.some(l => l.includes('link')));
    t.ok('リンクの先のものは消さない', !(await tgLog.remove('skills/pleiad/linked/file.md')) && (await fs.readFile(path.join(outside, 'file.md'), 'utf8')) === 'outside file');
    // 置き場自体がリンク
    const data2 = path.join(tmp, 'data2');
    await fs.mkdir(data2, { recursive: true });
    await fs.symlink(outside, path.join(data2, 'skills'), process.platform === 'win32' ? 'junction' : 'dir');
    const tgRoot = createSyncTargets({ dataDir: data2 });
    t.ok('skill の置き場自体がリンクなら運ばない・書かない', (await tgRoot.scan()).size === 0 && !(await tgRoot.write('skills/pleiad/new.md', Buffer.from('x'), 0)));

    // ---- 本物の設定の一覧: 運ぶのは sync の設定のうち、アカウントの範囲に置けるものだけ
    const synced = registry.settings.filter(syncedSetting).map(s => s.key).sort();
    t.ok('運ぶ設定は 言語・既定のエージェント・モデル・考える深さ・入力欄の呼び出しと候補・自動の圧縮 だけ',
      synced.join() === ['backend', 'compaction.auto', 'composer.historyRecall', 'composer.suggestions', 'effort', 'locale', 'model'].join(), synced.join());
    t.ok('この PC だけの設定（シェルのツール・記憶の学習・Chrome の待ち時間など）と全体の指示は sync でも運ばない',
      ['shellTool', 'contextRebuild', 'memoryLearnBackend', 'chromeIdleCloseMinutes', 'instructionBudget', 'plyInstructions']
        .every(k => !synced.includes(k)));

    // ---- 設定（defineSetting の形の作り物。prefs は範囲の層を持つ）
    //   locale        → アカウントにだけ置ける（頂へ書けばアカウントの層へ入る）
    //   compaction    → アカウントとこの PC（アカウントの層を読み書きし、この PC の層は読まず書かない）
    //   shell         → この PC だけ（sync でも運ばない）
    const prefs = {
      migrations: [SETTING_SCOPES],
      scopes: { account: { locale: 'en', autoCompaction: { enabled: true } }, host: { autoCompaction: { enabled: true, background: { enabled: false } }, shellTool: 'pwsh' }, folders: {} },
    };
    const top = () => ({ ...prefs.scopes.account, ...prefs.scopes.host, migrations: prefs.migrations, scopes: prefs.scopes });
    const calls = [];
    const ctx = () => ({
      prefs: async () => structuredClone(top()),
      writes: {
        // 頂への書き込み。アカウントにだけ置けるキーはアカウントの層へ入る（importTop と同じ向き）
        pref: async (key, value) => { calls.push(['top', key]); if (key === 'locale') prefs.scopes.account.locale = value; else prefs.scopes.host[key] = value; },
        scoped: { pref: async (where, key, value) => { calls.push([where.scope, key]); prefs.scopes[where.scope][key] = value; } },
        reset: async (where, keys) => { calls.push(['reset', where.scope, ...keys]); for (const k of keys) delete prefs.scopes[where.scope][k]; },
      },
    });
    const def = (key, prefKeys, extra) => ({
      key, prefKeys, sync: true, default: null, read: async c => (await c.prefs())[prefKeys[0]] ?? null,
      write: async (c, value) => c.writes.pref(prefKeys[0], value), ...extra,
    });
    const stubSettings = [
      def('locale', ['locale'], { default: 'ja', normalize: async (_c, v) => { if (!['ja', 'en'].includes(v)) throw Object.assign(new Error('bad'), { code: 'invalid' }); return { after: v }; } }),
      def('compaction.auto', ['autoCompaction'], { default: 'default' }),
      def('shellTool', ['shellTool']),
      def('notSynced', ['composerSuggestions'], { sync: false }),
      def('readOnlyOne', ['notifyEvents'], { readOnly: true }),
      def('noKeys', []),
    ];
    const notified = [];
    const ss = createSyncSettings({ settings: stubSettings, ctx, onWritten: k => notified.push(...k) });
    const listed = await ss.list();
    t.ok('運ぶのはアカウントの層の値（この PC の層の値は読まない）',
      JSON.stringify(listed) === JSON.stringify([{ key: 'locale', value: 'en' }, { key: 'compaction.auto', value: { enabled: true } }]), JSON.stringify(listed));
    t.ok('この PC だけの設定・sync: false・読むだけ・prefs のキーの無い設定は運ぶ設定ではない',
      ['shellTool', 'notSynced', 'readOnlyOne', 'noKeys'].every(k => !ss.has(k)) && ss.has('locale') && ss.has('compaction.auto'));
    t.ok('運ばない設定は受けても書かない・消さない', !(await ss.write('shellTool', 'bash')) && !(await ss.reset('shellTool')) && prefs.scopes.host.shellTool === 'pwsh');
    t.ok('受けた値は normalize を通してアカウントの層に書く', (await ss.write('locale', 'ja')) && prefs.scopes.account.locale === 'ja' && notified.includes('locale'));
    t.ok('normalize で落ちる値は書かない', !(await ss.write('locale', 'xx')) && prefs.scopes.account.locale === 'ja');
    calls.length = 0;
    t.ok('アカウントとこの PC に置ける設定は、アカウントの層にだけ書く（この PC の層はそのまま）',
      (await ss.write('compaction.auto', { enabled: false })) && prefs.scopes.account.autoCompaction?.enabled === false && prefs.scopes.host.autoCompaction?.background?.enabled === false
      && JSON.stringify(calls) === JSON.stringify([['account', 'autoCompaction']]), JSON.stringify(calls));
    calls.length = 0;
    t.ok('既定に戻すと、アカウントの層からだけ外す（この PC の層はそのまま）',
      (await ss.reset('compaction.auto')) && !('autoCompaction' in prefs.scopes.account) && prefs.scopes.host.autoCompaction?.background?.enabled === false
      && JSON.stringify(calls) === JSON.stringify([['reset', 'account', 'autoCompaction']]), JSON.stringify(calls));

    const tgS = createSyncTargets({ dataDir: path.join(tmp, 'data4'), settings: ss });
    prefs.scopes.account.autoCompaction = { enabled: true };
    const sScan = await tgS.scan();
    t.ok('設定は settings/<key> に JSON で載る', sScan.get('settings/compaction.auto')?.content.toString() === '{"enabled":true}' && sScan.get('settings/compaction.auto').kind === 'setting'
      && !sScan.has('settings/shellTool'));
    t.ok('運ぶ設定だけを運ぶ（carried）', tgS.carried('settings/locale') && tgS.carried('settings/compaction.auto') && !tgS.carried('settings/shellTool') && !tgS.carried('settings/notSynced'));
    t.ok('settings/<運ばない key> を受けても書かない', !(await tgS.write('settings/shellTool', Buffer.from('"bash"'), 0)) && prefs.scopes.host.shellTool === 'pwsh');
    t.ok('settings/<key> は normalize を通して書く', (await tgS.write('settings/locale', Buffer.from('"en"'), 0)) && prefs.scopes.account.locale === 'en');
    t.ok('壊れた JSON は書かない', !(await tgS.write('settings/locale', Buffer.from('{oops'), 0)) && prefs.scopes.account.locale === 'en');
    t.ok('消した設定を受けると、アカウントの層から外す', (await tgS.remove('settings/locale')) && !('locale' in prefs.scopes.account));
    t.ok('settings/<運ばない key> の消した印を受けても消さない', !(await tgS.remove('settings/shellTool')) && prefs.scopes.host.shellTool === 'pwsh');

    // 設定の範囲の移行が済んでいない（層が無い）: 運ばず・書かず、回ごと止める
    prefs.migrations = [];
    let threw = null;
    try { await tgS.scan(); } catch (e) { threw = e; }
    t.ok('層が無いと scan が投げる（頂の値をアカウントの値として配らない）', threw?.code === 'not_migrated');
    t.ok('層が無いと受けた値を書かない・消さない', !(await ss.write('locale', 'ja')) && !(await ss.reset('compaction.auto')) && prefs.scopes.account.autoCompaction?.enabled === true);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {});
  }
}
