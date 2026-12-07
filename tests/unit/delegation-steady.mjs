// 設定 › 委譲の候補の見せ方（web/routing-levels.mjs）。読み込み・インストール確認・アカウント確認の揺れで候補が消えたり、
// 「使えない」と出たりしないこと（docs/design-system.md §2.8 待ちの文言を出さない・委譲 › 候補の行）
//   - まだ読んでいない間（usageRead: false）: 候補の行は全部出し、使えない・アカウントなしの判定は出さず、場所取りの 1 行（pending）にする
//   - 読めたあと: 使えない候補は消さずに薄く（off）理由を添える。未インストール・アカウントなし・上限
//   - 候補の選択パネル: 開くたびにエージェントの一覧を読み直す。読み直しで一覧から消えても、前に見たエージェントは選べない行として残す。
//     モデルの一覧の読み直しが失敗しても、取れていた一覧を残す。読み込み中に待ちの文言を出さない
import { createRoutingLevels } from '../../web/routing-levels.mjs';
import { createRoutingModelsOf } from '../../web/ui/data/client-settings.mjs';
import { createSessionStore } from '../../web/session-store.mjs';
import { vocabKey } from '../../web/composer-vocab.mjs';
import { normalizeSettings } from '../../core/delegation-routing.mjs';
import { lang, setLanguage, t as tr } from '../../web/i18n.mjs';
import { el } from '../../web/dom.mjs';
import { N, stubPickerGeometry } from '../lib/dom-stub.mjs';

export const name = 'delegation-steady';
export const title = '委譲の候補: 読み込み前は場所取り・使えない候補は消さず薄く理由つき・選択パネルは開くたびに読み直しても候補が消えない';

// 画面の部品（React の RoutingCandidateUsage）の代わり。渡された行の中身を記録し、場所取りは文字なしの .rm-skel にする
function createUsageProbe(slot) {
  return {
    paint(lines) {
      slot.lines = lines;
      slot.replaceChildren(...lines.map(line => {
        if (line.pending) {
          const small = el('small', 'rt-pending');
          const skel = el('span', 'rm-skel');
          skel.setAttribute('aria-label', line.text);
          small.append(skel);
          return small;
        }
        return el('small', line.off ? 'rt-off' : null, line.text);
      }));
    },
    unmount() { slot.replaceChildren(); },
  };
}

const FAR_FUTURE = '2099-01-01T00:00:00.000Z';

export default async function (t) {
  const previousLanguage = lang;
  await setLanguage('ja');
  const waiting = [tr('composer.model.loading'), tr('routing.settings.loading'), tr('composer.effort.loading')];
  const notInstalled = tr('routing.unavailable.not_installed');
  const noAccount = tr('routing.unavailable.no_account');
  t.ok('（前提）待ちの文言と理由の文言が辞書にある', [...waiting, notInstalled, noAccount].every(text => text && !/^(composer|routing)\./.test(text)), [...waiting, notInstalled, noAccount].join(' / '));
  const settings = normalizeSettings({ tiers: { t1: ['claude:sonnet', 'codex:gpt-6-sol', 'fake:a'] } });
  const defaults = normalizeSettings({});
  const usable = candidate => ({ candidate, backend: candidate.split(':')[0], model: candidate.split(':')[1], usable: true, effort: { levels: [], fixed: null } });
  const unusable = (candidate, extra) => ({ ...usable(candidate), usable: false, reason: 'unavailable', ...extra });
  const catalogs = { claude: { sonnet: { label: 'Sonnet' }, opus: { label: 'Opus' } }, codex: { 'gpt-6-sol': { label: 'gpt-6-sol' } }, fake: { a: { label: 'A' } } };

  let data, installed = ['claude', 'codex', 'fake'], listCalls = 0, failModels = false, emptyModels = false, reloadMode = 'ok', modelsHold = null;
  const saved = { activeElement: document.activeElement, focus: N.prototype.focus };
  N.prototype.focus = function () { if (!this.disabled) document.activeElement = this; };
  const restoreGeometry = stubPickerGeometry();
  const wait = () => new Promise(resolve => setImmediate(resolve));
  const toggle = chip => chip.dispatchEvent({ type: 'click' });
  const usageOf = row => row.querySelector('.rt-cand-usage');

  // 画面 1 つ分（root・候補の面・読み直しの口）。data は共有（set で差し替えて描き直す）
  function mount(overrides = {}) {
    const root = el('div'), advancedBody = el('div');
    root.append(advancedBody);
    const view = { root, advancedBody, levels: null,
      paint: () => view.levels.replace([view.levels.block()]),
      rows: () => advancedBody.querySelectorAll('.rt-cand-row'),
      shown: () => root.querySelector('.rt-picker'),
      item: key => view.shown()?.querySelectorAll('.prow').find(b => b.dataset.key === key) };
    view.levels = createRoutingLevels({ root, advancedBody, getData: () => data, paintAdvanced: view.paint, save: async () => {}, showMenu() {},
      labelOf: id => ({ claude: 'Claude', codex: 'Codex' })[id] ?? id, modelName: (b, m) => catalogs[b]?.[m]?.label ?? m,
      modelsOf: overrides.modelsOf ?? (async b => { if (modelsHold) await modelsHold; if (failModels) throw new Error('models unavailable'); if (emptyModels) return {}; return structuredClone(catalogs[b] ?? {}); }),
      agents: () => installed,
      reloadAgents: async () => {
        listCalls++;
        if (reloadMode === 'throw') throw new Error('backends unavailable');
        if (reloadMode === 'empty') installed = [];
        return reloadMode === 'none' ? null : undefined;
      },
      loadEfforts: async () => ({}), createCandidateUsage: createUsageProbe });
    return view;
  }
  const set = (view, patch, candidates) => { data = { settings: structuredClone(settings), defaults, candidates, accounts: {}, endpoints: {}, conversationEfforts: {}, warnings: [], ...patch }; view.paint(); };
  try {
    const view = mount();
    const { rows, shown, item } = view;

    // ---- まだ読んでいない間: 候補は全部出し、判定は出さない
    set(view, { usageRead: false }, []);
    t.ok('読む前でも、保存した候補の行は全部出す', rows().map(r => r.dataset.candidate).join() === 'claude:sonnet,codex:gpt-6-sol,fake:a', rows().map(r => r.dataset.candidate).join());
    t.ok('読む前の下の行は場所取りの 1 行で、使えない・アカウントなしを出さない',
      rows().every(r => usageOf(r).lines.length === 1 && usageOf(r).lines[0].pending === true && !usageOf(r).lines[0].off && usageOf(r).querySelector('.rm-skel'))
      && !view.advancedBody.textContent.includes(notInstalled) && !view.advancedBody.textContent.includes(noAccount) && !view.advancedBody.textContent.includes(tr('routing.settings.loading')),
      view.advancedBody.textContent);
    t.ok('読む前の行は薄くしない（使えないと決めつけない）', rows().every(r => !r.classList.contains('off')));
    t.ok('場所取りは読み上げの名前を持つ（画面には文字を出さない）', usageOf(rows()[0]).querySelector('.rm-skel').getAttribute('aria-label') === tr('routing.settings.loading') && usageOf(rows()[0]).textContent === '');
    set(view, { usageRead: false, settings: { ...settings, enabled: false } }, []);
    t.ok('自動選択をオフにしているときは、読まなくても場所取りにしない', rows().every(r => !usageOf(r).lines.some(line => line.pending)));

    // ---- 読めたあと: 使えない候補は消さず、薄く理由を添える
    set(view, { usageRead: true }, [usable('claude:sonnet'), unusable('codex:gpt-6-sol', { detail: 'not_installed' }), unusable('fake:a', { detail: 'no_account' })]);
    t.ok('使えない候補も行を消さない', rows().length === 3);
    t.ok('未インストール・アカウントなしの行は薄く（off）、理由を添える',
      rows()[1].classList.contains('off') && usageOf(rows()[1]).lines[0].off === true && usageOf(rows()[1]).lines[0].text.includes(notInstalled)
      && rows()[2].classList.contains('off') && usageOf(rows()[2]).lines[0].off === true && usageOf(rows()[2]).lines[0].text.includes(noAccount),
      usageOf(rows()[1]).textContent + ' / ' + usageOf(rows()[2]).textContent);
    t.ok('使える候補は薄くしない', !rows()[0].classList.contains('off') && !usageOf(rows()[0]).lines[0].off);
    t.ok('読めたあとは場所取りを出さない', !view.advancedBody.querySelector('.rm-skel'));
    set(view, { usageRead: true }, [{ ...usable('claude:sonnet'), usable: false, reason: 'quota_high', until: FAR_FUTURE }, usable('codex:gpt-6-sol'), usable('fake:a')]);
    t.ok('上限で止まっている候補も消さず、薄く出す', rows().length === 3 && rows()[0].classList.contains('off') && usageOf(rows()[0]).lines[0].off === true);

    // ---- 選択パネル
    set(view, { usageRead: true }, ['claude:sonnet', 'codex:gpt-6-sol', 'fake:a'].map(usable));
    const chip = rows()[1].querySelector('.rt-picker-chip');
    toggle(chip);
    await wait();
    t.ok('開くとエージェントの一覧を 1 回読み直す', listCalls === 1, String(listCalls));
    t.ok('読み込み中に待ちの文言を出さない', waiting.every(text => !shown().textContent.includes(text)), shown().textContent);
    item('nav:agent').onclick();
    t.ok('入っているエージェントが選べる', ['claude', 'codex', 'fake'].every(id => item(`backend:${id}`)));
    toggle(chip);

    // 入れてある確認で codex が一覧から消えた（5 分ごとの確認の揺れ）。消さずに、選べない行として残す
    // （codex を選んでいる行ではなく、別の行（fake）から開く。選んでいる行は、選んでいる印のまま）
    installed = ['claude', 'fake'];
    const other = rows()[2].querySelector('.rt-picker-chip');
    toggle(other);
    await wait();
    item('nav:agent').onclick();
    const codex = item('backend:codex');
    t.ok('一覧から消えた（見たことのある）エージェントは、選択肢から消さない', Boolean(codex));
    t.ok('消えたエージェントは選べない行（無効）で、理由（未インストール）を添える', codex?.disabled === true && codex.textContent.includes(notInstalled), codex?.textContent);
    t.ok('ほかのエージェントは選べたまま', item('backend:claude')?.disabled !== true);
    toggle(other);

    // 一覧の読み直しが失敗・空でも、見たエージェントは残る
    for (const mode of ['throw', 'empty', 'none']) {
      reloadMode = mode; installed = ['claude', 'codex', 'fake'];
      toggle(chip);
      await wait();
      item('nav:agent')?.onclick();
      t.ok(`エージェントの一覧の読み直しが「${mode}」でも、パネルは開き、エージェントは消えない`, Boolean(shown()) && ['claude', 'codex', 'fake'].every(id => item(`backend:${id}`)), shown()?.textContent);
      toggle(chip);
    }
    reloadMode = 'ok'; installed = ['claude', 'codex', 'fake'];

    // モデルの一覧: 取れていたものは、読み直しの失敗で消さない
    toggle(chip);
    await wait();
    item('nav:model').onclick();
    t.ok('（前提）モデルの一覧が出る', Boolean(item('model:gpt-6-sol')));
    toggle(chip);
    failModels = true;
    toggle(chip);
    await wait();
    item('nav:model').onclick();
    t.ok('モデルの一覧の読み直しが失敗しても、取れていた一覧を出し続ける', Boolean(item('model:gpt-6-sol')), shown().textContent);
    toggle(chip);
    failModels = false; emptyModels = true;
    toggle(chip);
    await wait();
    item('nav:model').onclick();
    t.ok('モデルの一覧の読み直しが空でも、取れていた一覧を出し続ける', Boolean(item('model:gpt-6-sol')), shown().textContent);
    toggle(chip);
    emptyModels = false;

    // ---- 初めて開く（モデルの一覧がまだ無い）: 待つ間は文字でなく骨組み。操作は止め、読めたら選べる
    const fresh = mount();
    set(fresh, { usageRead: true }, ['claude:sonnet', 'codex:gpt-6-sol', 'fake:a'].map(usable));
    let release; modelsHold = new Promise(resolve => { release = resolve; });
    toggle(fresh.rows()[1].querySelector('.rt-picker-chip'));
    await wait();
    t.ok('初めて開いて待つ間は骨組みを出し、待ちの文言を出さない', Boolean(fresh.shown().querySelector('.rm-skel')) && waiting.every(text => !fresh.shown().textContent.includes(text)), fresh.shown().textContent);
    release(); modelsHold = null;
    await wait(); await wait();
    fresh.item('nav:model')?.onclick();
    t.ok('読めたら骨組みは消えてモデルが選べる', !fresh.shown().querySelector('.rm-skel') && Boolean(fresh.item('model:gpt-6-sol')), fresh.shown().textContent);

    // ---- 開き直しは語彙のキャッシュを通さず、サーバーの models を読み直す（読み直しの失敗・空で前の一覧を消さない仕組みは session-store と選択パネルが守る）
    const modelReads = [];
    const store = createSessionStore({ cmd: async (command, args) => {
      if (command === 'models') { modelReads.push(args); return structuredClone(catalogs[args.backend] ?? {}); }
      if (command === 'modes') return {};
      throw new Error(command);
    } });
    const wiredModelsOf = createRoutingModelsOf({
      backends: () => installed, cwd: () => '',
      loadVocab: (backend, account, cwd) => store.vocab.get(vocabKey({ backend, account, cwd })),
      refreshVocab: (backend, account, cwd) => store.refreshVocab(backend, account, cwd),
    });
    const wired = mount({ modelsOf: wiredModelsOf });
    set(wired, { usageRead: true }, ['claude:sonnet', 'codex:gpt-6-sol', 'fake:a'].map(usable));
    toggle(wired.rows()[1].querySelector('.rt-picker-chip'));
    await wait(); await wait(); await wait();
    const firstReads = modelReads.length;
    toggle(wired.rows()[1].querySelector('.rt-picker-chip'));
    await wait();
    toggle(wired.rows()[1].querySelector('.rt-picker-chip'));
    await wait(); await wait(); await wait();
    t.ok('2 回目に開いたときもキャッシュでなくサーバーの models を読む', firstReads > 0 && modelReads.length > firstReads,
      `${firstReads} → ${modelReads.length}: ${JSON.stringify(modelReads)}`);
  } finally {
    restoreGeometry();
    N.prototype.focus = saved.focus; document.activeElement = saved.activeElement;
    await setLanguage(previousLanguage);
  }
}
