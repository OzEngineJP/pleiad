import { runMark } from './arc.mjs';
import { dismissPopup } from './dismiss-popup.mjs';
import { el, svgEl } from './dom.mjs';
import { mountContextMeterMenu, mountContextStripMeter } from './generated/react.mjs';
import { t, lang } from './i18n.mjs';

export const compactNumber = value => `${Math.round(value / 1000)}k`;
export const compactTime = at => new Date(at).toLocaleTimeString(lang, { hour: '2-digit', minute: '2-digit' });

export function createContextStrip({ state, isNarrow, canCompactHere, requestCompaction,
  cancelScheduledCompaction, openAutoCompactionSettings, paintMoreEntry }) {
  const $ = id => document.getElementById(id);
  function closeMeterPop(focus = false) {
    $('contextMeterPop').hidden = true;
    $('contextMeter').setAttribute('aria-expanded', 'false');
    if (focus) $('contextMeter').focus();
  }
  /** 入力欄の上の帯の左（文脈）が描いたか。右端のバックグラウンドの入口（syncWorkEntry）と合わせて、帯ごと出すか決める */
  let contextShown = false;
  const stripNarrow = matchMedia('(max-width:480px)');
  // 帯は列の幅で縮める。右のパネルを開くと広い画面でも列が狭くなり、画面の幅の media query では縮まない。
  // 段 0 は広い形、1 は 480px 以下と同じ形（.compact）、2 は棒も外す（.tight）。入り切らなければ 1 段縮め、
  // 縮めたときに要った幅を覚えて、列がそこまで広がったら 1 段戻す
  let stripLevel = 0;
  const stripNeed = [];
  const stripIsNarrow = () => stripNarrow.matches || stripLevel > 0;
  function fitContextStrip() {
    const strip = $('contextStrip');
    const width = strip.getBoundingClientRect().width;
    if (strip.hidden || !width) return;
    const set = level => {
      stripLevel = level;
      strip.classList.toggle('compact', stripIsNarrow());
      strip.classList.toggle('tight', level > 1);
    };
    // 札が要る幅。押せる範囲の ::before が帯の外へ 2px 出るので、scrollWidth ではなく札の右端で測る
    const need = () => {
      const left = strip.getBoundingClientRect().left;
      let right = 0;
      for (const node of strip.children) if (node.offsetParent) right = Math.max(right, node.getBoundingClientRect().right - left);
      return right;
    };
    const before = stripLevel;
    while (stripLevel > 0 && width >= stripNeed[stripLevel - 1]) set(stripLevel - 1);
    if (stripLevel !== before) paintContextStrip(false);
    while (stripLevel < 2 && need() > width + 0.5) {
      stripNeed[stripLevel] = need();
      set(stripLevel + 1);
      paintContextStrip(false);
    }
  }
  // 札の中身（使用量・作業の数）が変わって幅が増えたときも測り直す
  {
    const fit = new ResizeObserver(() => fitContextStrip());
    for (const id of ['contextStrip', 'contextMeterWrap', 'usageChip', 'workEntry']) fit.observe($(id));
  }
  function syncStripVisible() {
    const strip = $('contextStrip');
    strip.hidden = (isNarrow() || !contextShown) && (isNarrow() || $('usageChip').hidden) && $('workEntry').hidden;
    strip.classList.toggle('compact', stripIsNarrow());
    if (strip.hidden) closeMeterPop();
  }
  /** 狭い画面（480px 以下）は、メーターを「文脈 ▬ 30% · ◷ 17:57」に縮め、数値と予約のキャンセルはメニューの頭へ移す。圧縮中・失敗はメーターの位置に出す */
  function paintContextStrip(fit = true) {
    paintContextStripNow();
    if (fit) fitContextStrip();
  }
  let paintContextMeter, paintContextMenu;
  function paintContextStripNow() {
    document.dispatchEvent(new Event('ply-context-usage'));
    const usage = state.contextWindow;
    const show = Boolean(state.current && (usage || state.compactionAt || state.compactionPhase || state.rebuildPhase));
    contextShown = show;
    const wrap = $('contextMeterWrap'), meter = $('contextMeter'), text = $('contextStripText'), status = $('contextStripStatus');
    if (!show) {
      wrap.hidden = true;
      text.textContent = '';
      for (const node of [...status.children]) if (node !== text) node.remove();
      $('contextStrip').removeAttribute('data-phase');
      syncStripVisible();
      return;
    }
    const narrow = stripIsNarrow();
    const phase = state.rebuildPhase?.phase === 'start' ? 'rebuilding'
      : state.compactionPhase?.phase === 'start' ? 'running' : state.compactionPhase?.phase === 'failed' ? 'failed' : state.compactionAt ? 'scheduled' : null;
    $('contextStrip').dataset.phase = phase ?? '';
    const time = state.compactionAt ? compactTime(state.compactionAt) : '';
    const amounts = usage ? { rate: Math.round(100 * usage.usedTokens / usage.windowTokens), used: compactNumber(usage.usedTokens), window: compactNumber(usage.windowTokens) } : null;
    // メーター: 文脈の使用量が分かるとき。狭い画面は予約だけでも出す（キャンセルの入口になる）。圧縮中・失敗は別の形に替わる
    const showMeter = Boolean((usage || (narrow && phase === 'scheduled')) && !(narrow && (phase === 'running' || phase === 'failed')));
    wrap.hidden = !showMeter;
    if (!showMeter) closeMeterPop();
    if (showMeter) {
      const scheduled = phase === 'scheduled';
      const spoken = [];
      if (usage) spoken.push(t('compaction.meterLabel', amounts));
      if (scheduled) spoken.push(t('compaction.scheduledSpoken', { time }));
      spoken.push(t('compaction.openActions'));
      paintContextMeter ??= mountContextStripMeter(meter);
      paintContextMeter({ amounts, narrow, scheduled, time });
      meter.setAttribute('aria-label', spoken.join(t('compaction.spokenJoin')));
      paintContextMenu ??= mountContextMeterMenu($('contextMeterPop'));
      paintContextMenu({ narrow, amounts, time, scheduled,
        disabled: !canCompactHere() || state.compactionPhase?.phase === 'start',
        compact: requestCompaction, cancel: cancelScheduledCompaction, settings: openAutoCompactionSettings });
    }
    // 状態の文（role=status は文だけ。ボタンの名前を状態として読ませない）
    for (const node of [...status.children]) if (node !== text) node.remove();
    const action = (label, run) => { const button = el('button', null, label); button.type = 'button'; button.onclick = run; status.append(button); };
    text.replaceChildren();
    const failed = state.compactionPhase?.phase === 'failed' ? state.compactionPhase : null;
    if (phase === 'rebuilding') {
      text.append(runMark(), t('contextRebuild.running'));
    } else if (phase === 'running') {
      if (narrow) text.append(runMark(), t('compaction.runningShort'));
      else text.append(t('compaction.running'));
    } else if (phase === 'failed') {
      if (narrow) {
        const warn = svgEl('svg', { class: 'i', viewBox: '0 0 24 24', 'aria-hidden': 'true' }); warn.append(svgEl('path', { d: 'M12 4l9 16H3z' }), svgEl('path', { d: 'M12 10v4' }), svgEl('path', { d: 'M12 17h.01' }));
        text.append(warn, t('compaction.failedShort'));
      } else text.append(t('compaction.failed'));
      text.title = failed.reason ?? '';
      if (canCompactHere()) action(t('compaction.retry'), () => requestCompaction());
      if (failed.reason && !narrow) status.append(el('small', null, failed.reason));
    } else if (phase === 'scheduled' && !narrow) {
      text.append(t('compaction.scheduled', { time }));
      action(t('compaction.cancel'), cancelScheduledCompaction);
    }
    if (phase !== 'failed') text.removeAttribute('title');
    syncStripVisible();
  }
  stripNarrow.addEventListener('change', () => { paintContextStrip(); paintMoreEntry(); });

  function bindContextMenu() {
    $('contextMeter').onclick = () => {
      const pop = $('contextMeterPop');
      if (!pop.hidden) return closeMeterPop(true);
      paintContextStripNow();
      pop.hidden = false;
      $('contextMeter').setAttribute('aria-expanded', 'true');
      pop.querySelector('button:not(:disabled)')?.focus();
    };
    dismissPopup({ isOpen: () => !$('contextMeterPop').hidden, surfaces: () => [$('contextMeterPop')],
      opener: () => $('contextMeter'), close: () => closeMeterPop(true) });
    document.addEventListener('keydown', event => {
      if ($('contextMeterPop').hidden) return;
      if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
        const items = [...$('contextMeterPop').querySelectorAll('button:not(:disabled)')];
        const index = items.indexOf(document.activeElement);
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
          : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
        event.preventDefault(); items[next]?.focus();
      }
    });
  }

  return { closeMeterPop, paintContextStrip, syncStripVisible, phoneView: stripNarrow, bindContextMenu };
}
