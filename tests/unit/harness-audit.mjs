import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { main, buildPlan, companiesFromTable, composeIssue, currentVersion, diffFindings, dueReason, extractData, guardProblems, loadGuides, recordState, tableBackends } from '../../scripts/harness-audit.mjs';

export const name = 'harness-audit';
export const title = '会社ごとの公式の指針の監査: 会社は振り分けの表から導く・版か期限で対象を決める・前回との差を Issue にする・出す前に検査する';

const DAY = 86400000;
const NOW = Date.parse('2026-12-16T00:00:00Z');

export default async function (t) {
  const guides = loadGuides();

  // 1. 会社の一覧は表から導く。表に載らない会社は出ず、表に載るが指針が無い backend は「未登録」に出る
  {
    t.ok('表の backend は表の順で重複しない', JSON.stringify(tableBackends({ a: ['x:', 'y:'], b: ['y:', 'z@acct-1:m'] })) === JSON.stringify(['x', 'y', 'z']));
    const def = companiesFromTable({ guides });
    t.ok('既定の表から Anthropic・OpenAI・Google が出る', ['anthropic', 'openai', 'google'].every((id) => def.companies.some((c) => c.id === id)), JSON.stringify(def.companies.map((c) => c.id)));
    const only = companiesFromTable({ guides, tiers: { t1: ['claude:'] } });
    t.ok('表に載らない会社は出ない', only.companies.map((c) => c.id).join() === 'anthropic');
    const extra = companiesFromTable({ guides, tiers: { t1: ['claude:', 'newco:'] } });
    t.ok('指針が未登録の backend は unregistered に出る', extra.unregistered.join() === 'newco');
    t.ok('どの会社にも公式の指針が 1 つ以上ある', Object.values(guides.companies).every((c) => c.guides.length > 0 && c.guides.every((g) => g.kind === 'skill' || /^https:\/\//.test(g.ref))));
  }

  // 2. 対象にするか: 記録なし・版の変更・30 日以上
  {
    const v = { claude: '2.1.0' };
    t.ok('記録が無ければ first', dueReason({ versions: v, previous: null, now: NOW }) === 'first');
    const prev = { at: new Date(NOW - 3 * DAY).toISOString(), versions: v };
    t.ok('版が同じで 30 日未満なら fresh', dueReason({ versions: v, previous: prev, now: NOW }) === 'fresh');
    t.ok('版が変わったら version', dueReason({ versions: { claude: '2.2.0' }, previous: prev, now: NOW }) === 'version');
    t.ok('版が取れなければ版では動かさない', dueReason({ versions: { claude: null }, previous: prev, now: NOW }) === 'fresh');
    t.ok('30 日以上たてば stale', dueReason({ versions: v, previous: { ...prev, at: new Date(NOW - 31 * DAY).toISOString() }, now: NOW }) === 'stale');
  }

  // 3. 計画: 対象の依頼文は写し・指針を含み、写しが無い会社は飛ばして理由を出す。記録を残せば次は対象外
  {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ply-audit-'));
    try {
      const file = path.join(root, 'results.json');
      fs.writeFileSync(file, JSON.stringify({ sample: { status: 'audited', findings: [] } }));
      const original = childProcess.execFileSync;
      let creates = 0, existing, offline = false;
      try {
        childProcess.execFileSync = (_, args) => {
          if (args[1] === 'list') {
            if (offline) throw Error('offline');
            return JSON.stringify(existing ? [existing] : []);
          }
          creates++;
          existing = { number: 7, title: args[args.indexOf('--title') + 1], body: fs.readFileSync(args.at(-1), 'utf8') };
          return 'issue/7';
        };
        syncBuiltinESMExports();
        const post = () => main(['issue', '--results', file, '--out', path.join(root, 'issue.md'), '--create']);
        await post();
        await post();
        t.ok('同じ監査の再試行は投稿を増やさない', creates === 1);
        offline = true;
        const before = creates;
        const failed = await post().then(code => code !== 0, () => true);
        t.ok('検索できなければ投稿前に止まる', failed && creates === before);
      } finally {
        childProcess.execFileSync = original;
        syncBuiltinESMExports();
      }
      fs.mkdirSync(path.join(root, 'tests/instruction-snapshots/ja'), { recursive: true });
      for (const f of ['claude', 'shared', 'common']) fs.writeFileSync(path.join(root, `tests/instruction-snapshots/ja/${f}.txt`), 'x');
      const versions = { claude: '1', codex: '1', 'pleiad-agent': '1', antigravity: '1' };
      const plan = buildPlan({ root, versions, now: NOW, guides });
      const claude = plan.companies.find((c) => c.company === 'anthropic');
      t.ok('写しのある会社は監査の対象で、依頼文に写し・指針・作業場所が入る', claude.audit && claude.prompt.includes('tests/instruction-snapshots/ja/claude.txt') && claude.prompt.includes('harness-audit') && claude.prompt.includes(root));
      t.ok('依頼文に未置換の {{…}} が残らない', !/\{\{\w+\}\}/.test(claude.prompt));
      t.ok('Anthropic の依頼文に、skill を起動できないときの代わりの読み方と guidesUnread への書き方がある', claude.prompt.includes('起動できない場合') && claude.prompt.includes('skill の本文のファイル') && claude.prompt.includes('guidesUnread に理由'));
      // claude の版は手元の CLI ではなく、同梱の SDK の package.json から読む
      fs.mkdirSync(path.join(root, 'node_modules/@anthropic-ai/claude-agent-sdk'), { recursive: true });
      fs.writeFileSync(path.join(root, 'node_modules/@anthropic-ai/claude-agent-sdk/package.json'), JSON.stringify({ version: '9.8.7' }));
      t.ok('claude の版は同梱の SDK の package.json の version', currentVersion('claude', { root }) === '9.8.7');
      t.ok('SDK が無ければ null（手元の CLI の版には替えない）', currentVersion('claude', { root: path.join(root, 'none') }) === null);
      const openai = plan.companies.find((c) => c.company === 'openai');
      t.ok('写しの無い会社は飛ばして理由を出す', !openai.audit && openai.skip === 'no-snapshot');
      t.ok('due は監査する会社の数', plan.due === 1);
      const state = recordState({}, { companies: ['anthropic'], versions, now: NOW, guides });
      const again = buildPlan({ root, versions, state, now: NOW + DAY, guides });
      t.ok('記録した会社は次は not-due', again.companies.find((c) => c.company === 'anthropic').skip === 'not-due');
      const bumped = buildPlan({ root, versions: { ...versions, claude: '2' }, state, now: NOW + DAY, guides });
      t.ok('版が変わった会社はまた対象', bumped.companies.find((c) => c.company === 'anthropic').audit === true);
      const unregistered = buildPlan({ root, versions, now: NOW, guides, tiers: { t1: ['claude:', 'newco:'] } });
      t.ok('未登録の backend は skip: unregistered で出る', unregistered.companies.some((c) => c.skip === 'unregistered' && c.backends[0] === 'newco'));
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  }

  // 4. 前回との差: 新しい・消えた・続いている。今回監査していない会社の前回の指摘は残る
  {
    const f = (title, target = 'core/a.mjs') => ({ title, target, severity: 'mid', reason: 'r', proposal: 'p' });
    const previous = { anthropic: [f('強調語が残っている'), f('道具の説明が長い')], openai: [f('別の指摘')] };
    const d = diffFindings({ anthropic: { status: 'audited', findings: [f('強調語が残っている '), f('新しい指摘')] }, openai: { status: 'skipped', reason: 'x' } }, previous);
    t.ok('新しく出た指摘', d.fresh.map((x) => x.title).join() === '新しい指摘');
    t.ok('消えた指摘', d.gone.map((x) => x.title).join() === '道具の説明が長い');
    t.ok('続いている指摘（空白の違いは同じとみなす）', d.kept.length === 1);
    t.ok('監査していない会社の前回の指摘は残る', d.data.openai.length === 1 && d.data.anthropic.length === 2);
  }

  // 5. Issue の本文: 埋め込みを読み戻せる・試行の印・飛ばした理由・初回の注記
  {
    const results = { anthropic: { status: 'audited', findings: [{ title: 't--x', target: 'core/a.mjs', severity: 'high', reason: 'r', proposal: 'p' }] }, google: { status: 'skipped', reason: '指針が開けなかった' } };
    const first = composeIssue({ results, previous: null, trial: true, date: '2026-12-16' });
    t.ok('試行の題に印が付く', first.title.startsWith('[試行] ハーネス監査'));
    t.ok('飛ばした会社と理由が書かれる', first.body.includes('指針が開けなかった'));
    const data = extractData(first.body);
    t.ok('埋め込みを読み戻せる', data?.anthropic?.[0]?.title === 't--x');
    const second = composeIssue({ results: { anthropic: { status: 'audited', findings: [] } }, previous: { number: 7, data }, date: '2026-12-17' });
    t.ok('前回の Issue があれば番号を出し、消えた指摘に載る', second.body.includes('#7') && second.diff.gone.length === 1);
    t.ok('本文にデータの区切り（-->）が混ざらない', !/-->[\s\S]*-->/.test(first.body));
  }

  // 6. 出す前の検査
  {
    // 検査に当たる形はその場で組む（本物の値に見える文字列を、このファイルに置かない）
    const win = ['C:', 'Users', 'x', 'y'].join('\\');
    const mac = ['', 'Users', 'x', 'y'].join('/');
    const mail = ['someone', 'example.test'].join('@');
    t.ok('手元のパスを止める', guardProblems('see D:/Documents/x').length > 0 && guardProblems(win).length > 0 && guardProblems(`open ${mac}`).length > 0);
    t.ok('メール・秘密らしい文字列を止める', guardProblems(mail).length > 0 && guardProblems('ghp_' + 'a'.repeat(30)).length > 0);
    t.ok('禁止語を止める', guardProblems('Alice さん', ['alice']).length > 0);
    t.ok('相対パスだけの本文は通す', guardProblems('core/backends/claude.mjs と tests/instruction-snapshots/ja/claude.txt').length === 0);
  }
}
