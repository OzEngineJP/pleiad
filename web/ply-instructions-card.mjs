// ==================== 設定 › コンテキスト「指示」のカードの「Pleiad の指示」（docs/design-system.md「コンテキスト」） ====================
// Pleiad が会話に毎ターン入れる指示の一覧（core/ply-instructions.mjs）。すべての場所に共通で、ファイルの担当によらない。
//   行: 並べ替えの取っ手（入る順。web/reorder.mjs。設定 › 委譲の候補と同じ部品）・名前・札（既定／既定から変更／委譲と連動）・入れる会話（弱い字）・スイッチ。
//   押すと下に中身（Markdown）と「編集」「削除」（既定は「既定に戻す」。委譲と連動は「設定 › 委譲で変える →」だけ）。
//   「＋ 指示を追加」と「編集」は同じシート（<dialog>。外部 MCP の追加シートと同じ形）。
// 変更はその場で保存し（setPlyInstructions）、カードの知らせ「保存しました」を出す。Pleiad の指示はどのエージェントにも毎ターン入れ直すので
// （Antigravity・Grok は発言の前に足す。core/backends/antigravity.mjs・grok.mjs）、始まっている会話にも次のターンから届く。
// 「新しい会話から反映」は付けない（2026-11-15、Grok の本物で、同じ会話の次のターンに切り替えが届くことを確かめた）。
// 描き直しても、フォーカスは同じ行の同じ操作（data-fk）に残す。
import { el } from './dom.mjs';
import { t, fmt } from './i18n.mjs';
import { renderMarkdown } from './render.mjs';
import { estimateTokens } from './token-estimate.mjs';
import { createReorder, moveItem, slideFrom } from './reorder.mjs';
import { agentChip, agentLegend, agentStrip, rowSwitch } from './context-matrix.mjs';

const TARGETS = ['all', 'parent', 'child'];
const NAME_SLOT = '\u0001';   // core/ply-instructions.mjs の見出しの型の、名前の位置
const HEAVY = 4000;           // これを超えたら弱い警告の一行（毎ターン入るので）

function button(text, className = 'btn', onClick) {
  const b = el('button', className, text);
  b.type = 'button';
  if (onClick) b.onclick = onClick;
  return b;
}
const plus = () => {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('aria-hidden', 'true');
  s.innerHTML = '<path d="M12 5v14M5 12h14"/>';
  return s;
};

// i18n-dynamic: context.ply.target.
// i18n-dynamic: context.ply.targetOpt.
// scope(): 設定 › プラグインの今の範囲（ADR 0348）。null = 全体の設定。Pleiad の指示はすべての場所に共通なので、
// フォルダーの範囲では見るだけ（足すボタン・スイッチ・並べ替えを止め、見出しの右は量だけ）
export function createPlyInstructions({ cmd, request = cmd, work, saved, openDelegation, opened, showMenu, onCount, scope = () => null,
  dialogParent = document.body, schedule = setTimeout, cancelScheduled = clearTimeout }) {
  const root = el('div', 'cx-block cx-ply');
  // フォルダーの範囲では、行を開く以外の操作を受け付けない（スイッチ・エージェント・並べ替え・メニュー）
  root.addEventListener('click', e => {
    if (!scope()) return;
    if (e.target.closest?.('.cx-sw, .cx-ag, .rt-grip, .cx-add')) { e.preventDefault(); e.stopImmediatePropagation(); }
  }, true);
  for (const type of ['keydown', 'pointerdown']) root.addEventListener(type, e => {
    if (scope() && e.target.closest?.('.rt-grip')) { e.preventDefault(); e.stopImmediatePropagation(); }
  }, true);
  // 並べ替えの結果の読み上げ。描き直しても外さない
  const status = el('div', 'visually-hidden');
  status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite'); status.setAttribute('aria-atomic', 'true');
  root.append(status);
  const announce = text => { status.textContent = text; };
  // wantFocus: 次の描き直しでフォーカスを置く操作（data-fk）。dirty: ドラッグ中に来た描き直しを終わるまで待たせている。
  // painted: 最後に描いた中身。ordering: 保存の応答を待っている並べ替えの数
  // confirmed: サーバーが最後に返した中身の写し（行のスイッチは押した行を先に書き換えるので、同じ物を指さない）
  let state = null, confirmed = null, wantFocus = '', dirty = false, painted = '', ordering = 0;
  const key = id => `ply:${id}`;
  const movable = () => (state?.items ?? []).filter(i => i.tag !== 'linked');
  const signature = () => `${JSON.stringify(state)}\n${[...opened].filter(k => k.startsWith('ply:')).join('\n')}`;
  const reorder = createReorder({ root, rowSelector: '.cx-item[data-order]', idOf: item => item.dataset.order, face: item => item.querySelector('.cx-row'),
    current: () => movable().map(i => i.id), showMenu, announce,
    // メニューとキーで動かしたときは、行が移る動きを見せる。落としたときは、もうその位置に空きがある
    move: (_group, id, to, by) => moveTo(id, to, by !== 'drag'),
    settled: focus => {
      if (focus) wantFocus = focus;
      if (focus || dirty) render();
    } });

  // 同じ中身なら描き直さない（保存の後に届く「設定が変わった」の知らせで、動いている途中の行を作り直さない）
  function apply(next) {
    state = next;
    confirmed = structuredClone(next);
    onCount?.(state ? state.items.length : 0);
    if (signature() !== painted) render();
  }
  async function load() {
    const next = await request('plyInstructions', {}).catch(() => null);
    if (ordering) return;   // 並べ替えの保存中。最後の応答が今の状態を運ぶ
    apply(next);
  }
  async function change(args, focus) {
    state = await request('setPlyInstructions', args);
    saved(false);
    confirmed = structuredClone(state);
    if (focus) wantFocus = focus;
    render();
  }
  /** 動かせる行の中で id を to 番目へ。先に画面を変えてから保存する（続けて動かせる）。 */
  function moveTo(id, to, slide) {
    const next = moveItem(movable().map(i => i.id), id, to);
    if (!next) return;
    const tops = slide ? rowTops() : null;
    const byId = new Map(state.items.map(i => [i.id, i]));
    let at = 0;
    state = { ...state, items: state.items.map(i => i.tag === 'linked' ? i : byId.get(next[at++])) };
    wantFocus = `order|ply|${id}`;
    render();
    if (tops) for (const [rowId, top] of rowTops()) slideFrom(rows().find(r => r.dataset.order === rowId), tops.get(rowId) - top);
    announce(t('common.reorder.moved', { name: byId.get(id).name, position: to + 1 }));
    ordering++;
    work(async () => {
      let saving = null, failed = null;
      try { saving = await request('setPlyInstructions', { action: 'order', ids: next }); } catch (e) { failed = e; }
      ordering--;
      if (failed) { if (!ordering) await load(); throw failed; }
      saved(false);
      confirmed = structuredClone(saving);
      if (!ordering) apply(saving);
    });
  }
  const rows = () => [...root.querySelectorAll('.cx-item')].filter(r => r.dataset.order);
  const rowTops = () => new Map(rows().map(r => [r.dataset.order, r.getBoundingClientRect?.().top]));
  const heading = name => String(state?.heading ?? NAME_SLOT).replace(NAME_SLOT, name);

  function render() {
    if (reorder.busy) { dirty = true; return; }
    dirty = false; painted = signature();
    const active = document.activeElement;
    const focus = wantFocus || (active && root.contains(active) ? active.dataset?.fk ?? '' : '');
    wantFocus = '';
    for (const child of [...root.children]) if (child !== status) child.remove();
    const sec = el('div', 'cx-sec');
    const folder = Boolean(scope());
    const title = el('h5', 'n', t('context.scope.sec.plyInstruction'));
    title.id = 'cxPlyTitle';
    const right = !state ? t('context.ply.scopePlain')
      : folder ? t('context.matrix.tokensTotal', { n: fmt.number(state.total) })
        : t('context.ply.scope', { tokens: fmt.number(state.total) });
    sec.append(title, el('span', 'r', right));
    root.append(sec);
    if (!state) { root.append(el('p', 'cx-empty', t('context.ply.unavailable'))); return; }
    if (state.agents?.length) root.append(agentLegend(state.agents));
    const list = el('div', 'cx-list');
    list.setAttribute('role', 'group'); list.setAttribute('aria-labelledby', title.id);
    for (const item of state.items) {
      // 行と開いた中身を 1 つにまとめる（並べ替えで一緒に動く）。動かせる行だけに data-order を付ける
      const box = el('div', 'cx-item');
      if (item.tag !== 'linked') box.dataset.order = item.id;
      box.append(row(item));
      if (opened.has(key(item.id))) box.append(peek(item));
      list.append(box);
    }
    if (!folder) {
      const add = button('', 'cx-add', () => openSheet(null, add));
      add.dataset.fk = 'add';
      add.append(plus(), document.createTextNode(t('context.ply.add')));
      list.append(add);
    } else {
      list.classList.add('ro');
      for (const b of list.querySelectorAll('.cx-sw, .cx-ag')) b.setAttribute('aria-disabled', 'true');
      for (const b of list.querySelectorAll('.rt-grip')) b.disabled = true;
    }
    root.append(list);
    if (state.total > HEAVY) root.append(el('p', 'cx-sub', t('context.ply.heavy')));
    if (focus) [...root.querySelectorAll('button')].find(b => b.dataset?.fk === focus)?.focus({ preventScroll: true });
  }

  function row(item) {
    const linked = item.tag === 'linked', off = !item.on || (linked && !state.routing);
    const r = el('div', 'cx-row ag' + (off ? ' off' : ''));
    r.dataset.id = item.id;
    if (linked) { const gap = el('span', 'cx-grip-gap'); gap.setAttribute('aria-hidden', 'true'); r.append(gap); }
    else r.append(reorder.handle('ply', item.id, item.name));
    const open = button('', 'cx-open');
    open.dataset.fk = `open|${item.id}`;
    open.setAttribute('aria-expanded', String(opened.has(key(item.id))));
    const body = el('span', 't');
    const nm = el('span', 'nm', item.name);
    const badge = item.tag === 'default' ? (item.modified ? t('context.ply.badge.modified') : t('context.ply.badge.default')) : linked ? t('context.ply.badge.linked') : '';
    if (badge) nm.append(el('span', 'cbadge', badge));
    const sub = [t(`context.ply.target.${item.target}`), linked && !state.routing ? t('context.ply.routingOff') : ''].filter(Boolean).join(' · ');
    body.append(nm, el('span', 'p', sub));
    open.append(body);
    open.onclick = () => {
      if (opened.has(key(item.id))) opened.delete(key(item.id)); else opened.add(key(item.id));
      wantFocus = open.dataset.fk;
      render();
    };
    r.append(open);
    if (linked) {
      const sw0 = el('span', 'cx-sw0'); sw0.setAttribute('aria-hidden', 'true'); r.append(sw0);
    } else {
      r.append(rowSwitch({
        checked: item.on,
        labelText: t('context.ply.switchAria', { name: item.name }),
        key: `sw|${item.id}`,
        keyAttr: 'fk',
        onToggle: () => {
          const prevOn = item.on;
          item.on = !prevOn;
          wantFocus = `sw|${item.id}`;
          render();
          work(async () => {
            try { await change({ action: 'toggle', id: item.id, on: !prevOn }, `sw|${item.id}`); }
            catch (e) { item.on = prevOn; render(); throw e; }
          });
        },
      }));
    }
    if (state.agents?.length) {
      r.append(agentStrip({
        agents: state.agents,
        labelText: t('context.matrix.agentsAria', { name: item.name }),
        renderCell: a => {
          if (linked) {
            return agentChip({
              agent: a.id,
              state: state.routing ? 'lockon' : 'lockoff',
              cell: { on: Boolean(state.routing), locked: true, reason: 'linked' },
              name: item.name,
              agentLabel: a.label,
              ariaLabel: t('context.matrix.agentAria', { agent: a.label, name: item.name }),
              key: `ag|${item.id}|${a.id}`,
              keyAttr: 'fk',
            });
          }
          if (!item.on) return agentChip({ agent: a.id, state: 'hide', name: item.name });
          const has = item.agents.includes(a.id);
          return agentChip({
            agent: a.id,
            state: has ? 'on' : 'off',
            name: item.name,
            agentLabel: a.label,
            ariaLabel: t('context.matrix.agentAria', { agent: a.label, name: item.name }),
            key: `ag|${item.id}|${a.id}`,
            keyAttr: 'fk',
            onToggle: () => {
              const prevOn = item.on, prevAgents = [...item.agents];
              const rem = prevAgents.filter(x => x !== a.id);
              const nextAgents = has ? (rem.length ? rem : [a.id]) : state.agents.map(x => x.id).filter(x => x === a.id || prevAgents.includes(x));
              const nextOn = has ? rem.length > 0 : true;
              const keepFk = nextOn ? `ag|${item.id}|${a.id}` : `sw|${item.id}`;
              item.on = nextOn;
              item.agents = nextAgents;
              wantFocus = keepFk;
              render();
              work(async () => {
                try { await change({ action: 'toggleAgent', id: item.id, agent: a.id, on: !has }, keepFk); }
                catch (e) { item.on = prevOn; item.agents = prevAgents; wantFocus = `ag|${item.id}|${a.id}`; render(); throw e; }
              });
            },
          });
        },
      }));
    }
    return r;
  }

  function peek(item) {
    const box = el('div', 'cx-peek');
    const text = el('div', 'body');
    text.innerHTML = renderMarkdown(item.body);
    const acts = el('div', 'acts');
    if (item.tag === 'linked') acts.append(button(t('context.ply.gotoDelegation'), 'cx-link', () => openDelegation?.()));
    else {
      const edit = button(t('context.ply.edit'), 'btn btn-quiet', () => openSheet(item, edit));
      acts.append(edit);
      if (item.tag === 'default') { if (item.modified) acts.append(button(t('context.ply.reset'), 'btn', () => work(() => change({ action: 'reset', id: item.id })))); }
      else {
        // 取り消せないので 2 回押して消す（外部 MCP の削除と同じ）
        const del = button(t('context.ply.delete'), 'btn');
        let armed = null;
        del.onclick = () => {
          if (!armed) { del.textContent = t('context.ply.deleteConfirm'); armed = schedule(() => { armed = null; del.textContent = t('context.ply.delete'); }, 3000); return; }
          cancelScheduled(armed);
          opened.delete(key(item.id));
          work(() => change({ action: 'delete', id: item.id }, 'add'));
        };
        acts.append(del);
      }
    }
    box.append(text, acts);
    return box;
  }

  // ---- 追加・編集のシート
  function openSheet(item, returnTo) {
    document.querySelector('dialog.ply-sheet')?.remove();
    const dialog = el('dialog', 'mcp-sheet ply-sheet');
    const form = el('form');
    const titleText = item ? t('context.ply.sheet.editTitle') : t('context.ply.sheet.addTitle');
    const head = el('h3', null, titleText);
    head.id = 'plySheetTitle'; head.tabIndex = -1;
    dialog.setAttribute('aria-labelledby', head.id);
    const nameField = el('label', 'mcp-field');
    const name = el('input'); name.value = item?.name ?? ''; name.placeholder = t('context.ply.sheet.namePlaceholder'); name.autocomplete = 'off';
    nameField.append(t('context.ply.sheet.name'), name);
    const bodyField = el('label', 'mcp-field');
    const body = el('textarea'); body.rows = 7; body.spellcheck = false; body.value = item?.body ?? '';
    const count = el('span', 'cnt');
    bodyField.append(t('context.ply.sheet.body'), body, count);
    const paintCount = () => { count.textContent = t('context.ply.sheet.tokens', { tokens: fmt.number(estimateTokens(`${heading(name.value.trim())}\n${body.value.trim()}`)) }); };
    // 入れる会話（1 つ選ぶ）
    let target = item?.target ?? 'all';
    const targetField = el('div', 'mcp-field');
    const targetLabel = el('span', null, t('context.ply.sheet.target')); targetLabel.id = 'plySheetTarget';
    const targetChips = el('div', 'cx-chips'); targetChips.setAttribute('role', 'radiogroup'); targetChips.setAttribute('aria-labelledby', targetLabel.id);
    const targetButtons = TARGETS.map(id => {
      const b = button(t(`context.ply.targetOpt.${id}`), 'cx-chip', () => { target = id; paint(); });
      b.setAttribute('role', 'radio'); b.dataset.v = id;
      targetChips.append(b);
      return b;
    });
    targetField.append(targetLabel, targetChips);
    // エージェント（1 つ以上）。一覧はサーバーが返す（state.agents。本番のエージェント全部）
    const selectable = state?.agents ?? [];
    let agents = item ? [...item.agents] : selectable.map(a => a.id);
    const agentField = el('div', 'mcp-field');
    const agentLabel = el('span', null, t('context.ply.sheet.agents')); agentLabel.id = 'plySheetAgents';
    const agentChips = el('div', 'cx-chips'); agentChips.setAttribute('role', 'group'); agentChips.setAttribute('aria-labelledby', agentLabel.id);
    const agentButtons = selectable.map(({ id, label }) => {
      const b = button(label, 'cx-chip', () => {
        agents = agents.includes(id) ? (agents.length > 1 ? agents.filter(a => a !== id) : agents) : [...agents, id];
        paint();
      });
      b.dataset.v = id;
      agentChips.append(b);
      return b;
    });
    agentField.append(agentLabel, agentChips);
    const error = el('p', 'mcp-error'); error.setAttribute('role', 'alert');
    const acts = el('div', 'mcp-acts');
    const go = button(t('context.ply.sheet.save'), 'btn btn-primary'); go.type = 'submit';
    acts.append(button(t('context.cancel'), 'btn', () => dialog.close()), go);
    form.append(head, nameField, bodyField, targetField, agentField, error, acts);
    dialog.append(form);
    function paint() {
      for (const b of targetButtons) b.setAttribute('aria-checked', String(b.dataset.v === target));
      for (const b of agentButtons) b.setAttribute('aria-pressed', String(agents.includes(b.dataset.v)));
    }
    name.oninput = paintCount;
    body.oninput = paintCount;
    form.onsubmit = async e => {
      e.preventDefault();
      error.textContent = '';
      if (!name.value.trim()) { error.textContent = t('context.ply.sheet.nameRequired'); name.focus(); return; }
      if (!body.value.trim()) { error.textContent = t('context.ply.sheet.bodyRequired'); body.focus(); return; }
      go.disabled = true;
      try {
        await change({ action: 'save', ...(item ? { id: item.id } : {}), name: name.value.trim(), body: body.value.trim(), target, agents });
        if (item) opened.add(key(item.id));
        dialog.close();
        render();
      } catch (err) { error.textContent = err.message; }
      finally { go.disabled = false; }
    };
    dialog.addEventListener('close', () => {
      dialog.remove();
      (returnTo?.isConnected ? returnTo : item ? root.querySelector(`.cx-row[data-id="${item.id}"] .cx-open`) : root.querySelector('.cx-add'))?.focus();
    });
    dialogParent.append(dialog);
    paint(); paintCount();
    dialog.showModal();
    (item ? head : name).focus();
  }

  return { root, load, render };
}
