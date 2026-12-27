import { channelHosts } from '../workspace-hosts.mjs';
import { el } from '../dom.mjs';
import { t } from '../i18n.mjs';
import { isComposingKey } from '../keyboard.mjs';
import { sourceView } from './bot-model.mjs';
import { botIcon } from './bot-icon.mjs';
// i18n-dynamic: channels:memory.use.
// i18n-dynamic: channels:memory.useSub.
// i18n-dynamic: channels:memory.kind.
const FOLDERS = ['rule', 'scene', 'fact', 'dated', 'idle'];
const USES = ['rule', 'scene', 'fact', 'dated'];
const PAGE_SIZE = 4;
const kindFolderOf = (entry) => {
  if (entry.kind === 'stop' || entry.status === 'dropped') return 'stop';
  return ['decision', 'pref', 'share'].includes(entry.kind) ? entry.kind : 'note';
};
const useOf = (entry) => {
  if (USES.includes(entry.use)) return entry.use;
  if (entry.tier === 'workspace' && entry.workspace) return 'scene';
  if (entry.handedAtStart || entry.tier === 'always') return 'rule';
  return 'fact';
};
const folderOf = (entry) => (entry.faded || entry.tier === 'archive' ? 'idle' : useOf(entry));
const searchText = (text) => text.normalize('NFKC').toLocaleLowerCase();
const dayMonth = (at) => { const d = new Date(at); return `${d.getMonth() + 1}/${d.getDate()}`; };
const dateMonth = (iso) => { const [, month, day] = String(iso).split('-').map(Number); return `${month}/${day}`; };
let nextListId = 0;

export const UNDO_MS = 12000;
const FADE_MS = 240;
const TEXT_MAX = 300;
const WORKSPACE_MAX = 500;

const reduced = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
const message = (e) => (e && typeof e === 'object' && 'message' in e ? e.message : String(e));

export function createMemoryList(host, { lookup, openSource }) {
  const root = el('div', 'mem-wrap');
  const S = {
    bot: null,
    // 見せている bot の記憶の写し。entries: null = まだ読んでいない
    own: { entries: null, error: '' },
    editing: null,   // 直している行の id
    draft: '',       // 直している途中の字（別の端末の変更で描き直しても消さない）
    draftUse: '',    // 直している途中の使い道（'' = 変えない）と作業場所・期日
    draftWs: '',
    draftExp: '',
    focusEdit: false,
    seq: 0,          // 読み込みの番号
  };
  let detail = null;
  let query = '';
  let opened = new Set(['rule']);
  const limits = new Map();
  const listId = ++nextListId;
  const core = el('div', 'memcore');
  const controls = el('div', 'mem-controls');
  const search = el('input', 'mem-control');
  search.type = 'search';
  search.placeholder = t('channels:memory.search');
  search.setAttribute('aria-label', search.placeholder);
  search.oninput = () => {
    query = searchText(search.value.trim());
    for (const key of FOLDERS) opened.delete(`search:${key}`);
    detail = null;
    limits.clear();
    stopEditing();
  };
  const results = el('p', 'mem-results');
  results.setAttribute('role', 'status');
  controls.append(search);
  const undo = el('div', 'mem-undo');
  undo.hidden = true;
  undo.setAttribute('role', 'status');
  let undoTimer = null;
  const note = el('p', 'mem-err');
  note.setAttribute('role', 'alert');
  note.hidden = true;
  root.append(controls, results, core, note, undo);

  const showError = (text) => { note.textContent = text; note.hidden = !text; };

  // ---------------------------------------------------------------- 描画
  function sourceLabel(source, view) {
    const where = view.where.name;
    return [...new Set([where, source.threadTitle].filter(Boolean))].join(' › ') || t('channels:memory.source.none');
  }

  function sourceNode(entry) {
    const box = el('span', 'src');
    const sources = Array.isArray(entry.sources) ? entry.sources : [];
    const first = sources.find((s) => s?.kind === 'post' || s?.kind === 'message');
    if (!first) {
      box.classList.add('untrusted');
      box.textContent = entry.by?.kind === 'human' ? t('channels:memory.source.written') : t('channels:memory.source.none');
    } else {
      const v = sourceView(first, lookup());
      const text = sourceLabel(first, v);
      const image = v.where.type === 'dm' ? botIcon(v.where, 'src-bot-icon') : null;
      if (v.target) {
        const link = el('button', 'src-link', text);
        if (image) link.prepend(image);
        link.type = 'button';
        link.title = t('channels:memory.source.open');
        link.onclick = () => openSource(v.target);
        box.append(link);
      } else {
        box.classList.add('untrusted');
        box.textContent = text;
        if (image) box.prepend(image);
      }
      if (sources.length > 1) box.append(el('span', 'src-more', t('channels:memory.source.more', { n: sources.length - 1 })));
    }
    if ((entry.updatedAt ?? 0) - (entry.at ?? 0) > 60000) {
      const v = sourceView({ kind: 'post', at: entry.updatedAt }, lookup());
      box.append(el('span', 'src-more', t('channels:memory.source.edited', { when: v.date ?? t('channels:memory.source.today') })));
    }
    return box;
  }

  /** 行の使い道の札（場面のふるまいは場所の最後の名前を添え、全体は title に） */
  function useNode(entry) {
    const use = useOf(entry);
    const place = use === 'scene' ? entry.workspace ?? '' : '';
    const name = place.split('/').filter(Boolean).pop() ?? '';
    const node = el('span', 'mem-kind mem-tier', name ? `${t(`channels:memory.use.${use}`)} · ${name}` : t(`channels:memory.use.${use}`));
    node.dataset.use = use;
    if (place) node.title = place;
    return node;
  }

  /** 使い道を選び、場面なら作業場所、期限つきなら期日を付ける。 */
  function placeControls(onKey) {
    const box = el('span', 'mem-place');
    const select = el('select', 'fin memtier');
    select.setAttribute('aria-label', t('channels:memory.useLabel'));
    for (const value of USES) select.add(new Option(t(`channels:memory.use.${value}`), value));
    select.value = S.draftUse;
    // 作業場所（場面のふるまい）と期日（期限つき）は 1 つの欄を使い回す。使い道に合わせて type・説明・値を切り替える。
    const field = el('input', 'fin memws');
    field.maxLength = WORKSPACE_MAX;
    field.autocomplete = 'off';
    const sync = () => {
      const use = select.value;
      field.hidden = use !== 'scene' && use !== 'dated';
      field.type = use === 'dated' ? 'date' : 'text';
      field.placeholder = use === 'scene' ? t('channels:memory.workspacePlaceholder') : '';
      field.setAttribute('aria-label', use === 'dated' ? t('channels:memory.expiresLabel') : t('channels:memory.workspaceLabel'));
      field.value = use === 'dated' ? S.draftExp : use === 'scene' ? S.draftWs : '';
    };
    select.addEventListener('change', () => { S.draftUse = select.value; sync(); });
    field.addEventListener('input', () => { if (select.value === 'dated') S.draftExp = field.value; else S.draftWs = field.value; });
    field.addEventListener('keydown', onKey);
    sync();
    box.append(select, field);
    return box;
  }

  function rowNode(entry, showHosts) {
    const row = el('div', 'mem');
    row.dataset.id = entry.id;
    const tx = el('span', 'tx');
    const acts = el('span', 'acts2');
    if (S.editing === entry.id) {
      row.classList.add('editing');
      const input = el('input', 'fin memedit');
      input.type = 'text';
      input.value = S.draft || entry.text;
      input.addEventListener('input', () => { S.draft = input.value; });
      input.maxLength = TEXT_MAX;
      input.setAttribute('aria-label', t('channels:memory.editLabel'));
      input.autocomplete = 'off';
      const cancel = el('button', 'btn', t('channels:memory.cancel'));
      cancel.type = 'button';
      const save = el('button', 'btn link', t('channels:memory.save'));
      save.type = 'button';
      cancel.onclick = () => stopEditing();
      save.onclick = () => saveEdit(entry, input.value);
      const onKey = (e) => {
        if (isComposingKey(e)) return;
        if (e.key === 'Enter') { e.preventDefault(); saveEdit(entry, input.value); }
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); stopEditing(); }
      };
      input.addEventListener('keydown', onKey);
      tx.append(input, placeControls(onKey), sourceNode(entry));
      acts.append(cancel, save);
      if (S.focusEdit) {
        S.focusEdit = false;
        queueMicrotask(() => { input.focus(); input.setSelectionRange(input.value.length, input.value.length); });
      }
    } else {
      const toggle = el('button', 'mem-record');
      toggle.type = 'button';
      toggle.setAttribute('aria-expanded', String(detail === entry.id));
      toggle.append(el('span', 'tx-text', entry.text));
      const source = entry.sources?.find((s) => s.kind === 'post' || s.kind === 'message');
      const origin = source ? sourceLabel(source, sourceView(source, lookup()))
        : t(entry.by?.kind === 'human' ? 'channels:memory.source.written' : 'channels:memory.source.none');
      const folder = folderOf(entry);
      const prefix = folder === 'idle' && entry.forgetAt ? t('channels:memory.forgetAt', { date: dayMonth(entry.forgetAt) })
        : folder === 'dated' && entry.expires ? t('channels:memory.until', { date: dateMonth(entry.expires) }) : '';
      // 別のホストで覚えた記憶にだけ、覚えたホストの名前を同じ薄い行に足す（1 台だけなら何も足さない）
      const learned = showHosts && entry.otherHost ? t('channels:memory.learnedOn', { name: entry.otherHost.name?.trim() || t('channels:memory.otherHost') }) : '';
      toggle.append(el('span', 'mem-origin', [prefix, learned, origin].filter(Boolean).join(' · ')));
      toggle.onclick = () => {
        detail = detail === entry.id ? null : entry.id;
        paint({ row: entry.id });
      };
      tx.append(toggle);
      if (detail !== entry.id) {
        row.append(tx);
        return row;
      }
      tx.append(sourceNode(entry));
      tx.append(useNode(entry));
      const fix = el('button', 'btn forget', t('channels:memory.edit'));
      fix.type = 'button';
      fix.dataset.act = 'edit';
      fix.setAttribute('aria-label', t('channels:memory.editAria', { text: entry.text }));
      fix.onclick = () => { S.editing = entry.id; S.draft = ''; S.draftUse = useOf(entry); S.draftWs = entry.workspace ?? ''; S.draftExp = entry.expires ?? ''; S.focusEdit = true; showError(''); paint(); };
      const gone = el('button', 'btn forget', t('channels:memory.forget'));
      gone.type = 'button';
      gone.dataset.act = 'forget';
      gone.setAttribute('aria-label', t('channels:memory.forgetAria', { text: entry.text }));
      gone.onclick = () => forget(entry, row);
      acts.append(fix, gone);
    }
    row.append(tx, acts);
    return row;
  }

  function paint({ folder, row } = {}) {
    const focused = document.activeElement;
    if (core.contains(focused)) {
      folder ??= focused.closest('.mem-folder-toggle')?.dataset.folder;
      row ??= focused.closest('.mem-record')?.closest('.mem')?.dataset.id;
    }
    const state = S.own;
    const unavailable = state.entries == null || state.error;
    results.hidden = unavailable || !query;
    if (unavailable) {
      core.replaceChildren(el('div', 'mem-empty', state.error || t('channels:memory.loading')));
      return;
    }
    const showHosts = state.entries.some(entry => entry.otherHost) && channelHosts(host, 'create').length > 1;
    const buckets = new Map(FOLDERS.map((key) => [key, []]));
    const sorted = [...state.entries].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
    let count = 0;
    for (const entry of sorted) {
      if (entry.kind === 'promise') continue;
      const key = folderOf(entry);
      const sourceNames = (entry.sources ?? []).map((source) => sourceLabel(source, sourceView(source, lookup())));
      const names = [t(`channels:memory.use.${key}`), t(`channels:memory.kind.${kindFolderOf(entry)}`), t(`channels:memory.use.${useOf(entry)}`)];
      if (query && !searchText([entry.text, ...sourceNames, ...names].join(' ')).includes(query)) continue;
      buckets.get(key).push(entry);
      count++;
    }
    for (const [key, entries] of buckets) {
      if (key === 'idle') entries.sort((a, b) => (a.forgetAt ?? Infinity) - (b.forgetAt ?? Infinity) || (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
      else if (key === 'dated') entries.sort((a, b) => String(a.expires ?? '9999').localeCompare(String(b.expires ?? '9999')) || (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
    }
    results.textContent = t('channels:memory.count', { n: count });
    const nodes = [];
    for (const [key, entries] of buckets) {
      if (!entries.length) continue;
      const section = el('section', 'mem-folder');
      const button = el('button', 'mem-folder-toggle');
      button.type = 'button';
      button.dataset.folder = key;
      const expanded = query ? !opened.has(`search:${key}`) : opened.has(key);
      const records = el('div', 'mem-records');
      records.id = `mem-folder-${listId}-${key}`;
      records.hidden = !expanded;
      button.setAttribute('aria-controls', records.id);
      button.setAttribute('aria-expanded', String(expanded));
      const pocket = el('span', 'mem-pocket');
      pocket.setAttribute('aria-hidden', 'true');
      pocket.append(el('span', 'mem-sheet'));
      button.append(pocket, el('span', 'mem-fname', t(`channels:memory.use.${key}`)),
        el('span', 'mem-count', t('channels:memory.count', { n: entries.length })),
        el('span', 'mem-fsub', t(`channels:memory.useSub.${key}`)));
      button.onclick = () => {
        const expandedKey = query ? `search:${key}` : key;
        if (opened.has(expandedKey)) opened.delete(expandedKey);
        else opened.add(expandedKey);
        paint({ folder: key });
      };
      if (expanded) {
        const limit = limits.get(key) ?? PAGE_SIZE;
        records.append(...entries.slice(0, limit).map((entry) => rowNode(entry, showHosts)));
        if (entries.length > limit) {
          const more = el('button', 'btn link mem-more', t('channels:memory.more', { n: entries.length - limit }));
          more.type = 'button';
          more.onclick = () => {
            limits.set(key, limit + PAGE_SIZE);
            paint({ row: entries[limit].id });
          };
          records.append(more);
        }
      }
      section.append(button, records);
      nodes.push(section);
    }
    core.replaceChildren(...nodes);
    if (folder) core.querySelector(`[data-folder="${folder}"]`)?.focus();
    if (row) core.querySelector(`[data-id="${CSS.escape(row)}"] .mem-record`)?.focus();
  }

  // ---------------------------------------------------------------- 読み込み
  async function load() {
    const layer = S.bot?.id;
    if (!layer) return;
    const seq = ++S.seq;
    // 続けて呼ばれたときは最後の 1 回だけを当てる。別の bot に替わっていたら捨てる
    const stale = () => S.bot?.id !== layer || S.seq !== seq;
    try {
      // memoryChanged などで画面が自分で読み直すので、止まったクラウドは起こさない
      const entries = await host.invoke('memory.list', { layer }, undefined, { background: true });
      if (stale()) return;
      S.own = { entries: Array.isArray(entries) ? entries : [], error: '' };
    } catch (e) {
      if (stale() || e?.code === 'stopped-unavailable') return;
      S.own = { entries: S.own.entries, error: t('channels:memory.loadFailed', { error: message(e) }) };
    }
    paint();
  }

  // ---------------------------------------------------------------- 直す・忘れる
  function stopEditing() { const row = S.editing; S.editing = null; S.draft = ''; S.draftUse = ''; S.draftWs = ''; S.draftExp = ''; paint({ row }); }

  /** 本文・段・作業場所のうち、今の行から変わるものだけを memory.edit へ送る（無ければ何も送らず閉じる） */
  async function saveEdit(entry, raw) {
    const text = String(raw ?? '').replace(/\s+/g, ' ').trim();
    const args = {};
    if (text && text !== entry.text) args.text = text;
    const ws = S.draftWs.trim();
    const use = S.draftUse;
    if (use !== (entry.use ?? useOf(entry))) args.use = use;
    // 使い道が今の行から変わらず、作業場所も触っていないときは、段（tier）を計算し直さない
    // （本文だけ直した人が、アーカイブの行や作業場所の無い workspace の行の段を変えてしまわないように）。
    const placeTouched = use === 'scene' && ws !== (entry.workspace ?? '');
    const tier = use === 'rule' ? 'always' : use === 'scene' && ws ? 'workspace' : 'standard';
    const retier = use !== useOf(entry) || placeTouched;
    if (retier && tier !== (entry.tier ?? 'standard')) args.tier = tier;
    if (placeTouched) args.workspace = ws;
    if (use === 'dated' && S.draftExp !== (entry.expires ?? '')) args.expires = S.draftExp || null;
    // 期限つきから外すときは期日も外す（残すと、期日が過ぎたとき使い道を問わず夜の整理で消される）。
    if (use !== useOf(entry) && use !== 'dated' && entry.expires) args.expires = null;
    // 作業場所は検査が null を受け付けないので、空文字で外す（service の edit が、作業場所に限らない段への変更で外す）。
    if (retier && use !== 'scene' && entry.workspace && (entry.tier === 'workspace' || tier === 'always')) args.workspace = '';
    if (!Object.keys(args).length) { stopEditing(); return; }
    try {
      const done = await host.invoke('memory.edit', { id: entry.id, ...args });
      if (S.editing === entry.id) S.editing = null;
      S.draft = '';
      S.draftUse = '';
      S.draftWs = '';
      S.draftExp = '';
      const s = S.own;
      if (s.entries) s.entries = s.entries.map((e) => (e.id === entry.id ? { ...e, ...done } : e));
      showError('');
      paint();
    } catch (e) {
      showError(t('channels:memory.editFailed', { error: message(e) }));
    }
  }

  function clearUndo() {
    clearTimeout(undoTimer);
    undoTimer = null;
    undo.hidden = true;
    undo.replaceChildren();
  }

  async function forget(entry, row) {
    showError('');
    row.classList.add('gone');
    row.querySelectorAll('button').forEach((b) => { b.disabled = true; });
    try {
      await host.invoke('memory.forget', { id: entry.id });
    } catch (e) {
      row.classList.remove('gone');
      row.querySelectorAll('button').forEach((b) => { b.disabled = false; });
      showError(t('channels:memory.forgetFailed', { error: message(e) }));
      return;
    }
    await new Promise((r) => setTimeout(r, reduced() ? 0 : FADE_MS));
    const s = S.own;
    if (s.entries) s.entries = s.entries.filter((e) => e.id !== entry.id);
    paint();
    const clip = [...entry.text].length > 30 ? `${[...entry.text].slice(0, 29).join('')}…` : entry.text;
    const back = el('button', 'btn link', t('channels:memory.undo'));
    back.type = 'button';
    back.onclick = async () => {
      back.disabled = true;
      try {
        const restored = await host.invoke('memory.unforget', { id: entry.id });
        clearUndo();
        const t2 = S.own;
        if (t2.entries && !t2.entries.some((e) => e.id === restored.id)) t2.entries = [...t2.entries, restored];
        paint();
      } catch (e) {
        back.disabled = false;
        showError(t('channels:memory.undoFailed', { error: message(e) }));
      }
    };
    undo.replaceChildren(el('span', 'undo-text', t('channels:memory.forgotten', { text: clip })), back);
    undo.hidden = false;
    clearTimeout(undoTimer);
    undoTimer = setTimeout(clearUndo, UNDO_MS);
  }

  return {
    el: root,
    /** 見せる bot を替える（null で空に）。記憶の写しは読み直す */
    setBot(bot) {
      if (S.bot?.id === bot?.id) {
        if (bot) { S.bot = bot; paint(); }
        return;
      }
      S.bot = bot ?? null;
      detail = null;
      search.value = query = '';
      opened = new Set(['rule']);
      limits.clear();
      S.own = { entries: null, error: '' };
      S.editing = null;
      S.draft = '';
      S.draftUse = '';
      S.draftWs = '';
      S.draftExp = '';
      clearUndo();
      showError('');
      paint();
      if (bot) load();
    },
    /** 記憶を読み直す（memoryChanged）。layer を渡したときは、見せている bot の層のときだけ。直している間は本文を上書きしないよう、描き直しは直し終えてから */
    refresh(layer) {
      if (!S.bot || (layer != null && layer !== S.bot.id)) return;
      load();
    },
    /** 出どころの字に使う外の写し（チャンネル・bot・会話）が変わった */
    repaint: paint,
  };
}
