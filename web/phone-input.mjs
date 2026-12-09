// The overlay is focused synchronously inside the tap, before any network round trip.
import { el } from './dom.mjs';
import { t } from './i18n.mjs';
import { ensureBrowserControlStyles } from './chrome-control.mjs';
import { hide } from './motion.mjs';
import { setShownOnChange } from './ui/shown-state.mjs';

/** Composition updates never insert text; only compositionend commits it once. */
export function createCompositionInput(send) {
  let composing = false, committed = null;
  return {
    start() { composing = true; committed = null; },
    update(text) { if (composing) send({ type: 'composition', text }); },
    end(text, stamp = 0) { if (!composing) return; composing = false; committed = { text, stamp }; send({ type: 'composition', text: '' }); if (text) send({ type: 'text', text }); },
    input(text, { isComposing = false, inputType = '', stamp = 0 } = {}) {
      if (composing || isComposing) return;
      if (committed && text === committed.text && (inputType.includes('Composition') || Math.abs(stamp - committed.stamp) < 40)) { committed = null; return; }
      committed = null; if (text) send({ type: 'text', text });
    },
    reset() { if (composing) send({ type: 'composition', text: '' }); composing = false; committed = null; },
    get composing() { return composing; },
  };
}

export function fieldAt(fields, point) {
  return [...fields].reverse().find(field => point.x >= field.x && point.y >= field.y && point.x <= field.x + field.width && point.y <= field.y + field.height) ?? null;
}

/** Receive field/sheet events; reset on target changes, destroy on close. */
export function createPhoneInput({ surface, mountSheet, send = () => {}, getRect = () => surface?.getBoundingClientRect(), getKeyboardRect = getRect, getMetadata = () => ({}), onPan = () => {}, phone = true, onError = () => {}, onCopy = null, viewOnly = () => false } = {}) {
  // The caller can construct the part before mounting its surface.
  if (!surface) return { focus() {}, blur() {}, beforeTap() { return true; }, receive() {}, refresh() {}, reset() {}, destroy() {} };
  ensureBrowserControlStyles();
  const overlay = el('textarea', 'b2-phone-input'); overlay.setAttribute('aria-label', t('control:keyboardInput'));
  overlay.autocomplete = 'off'; overlay.autocapitalize = 'off'; overlay.spellcheck = false; overlay.tabIndex = -1;
  // A textarea cannot be type=password, so password fields get their own overlay (no prediction or keyboard learning).
  const secret = el('input', 'b2-phone-input'); secret.type = 'password'; secret.setAttribute('aria-label', t('control:keyboardInput'));
  secret.autocomplete = 'off'; secret.autocapitalize = 'off'; secret.spellcheck = false; secret.tabIndex = -1;
  const note = el('div', 'b2-phone-note', t('control:passwordNote')); hide(note); note.setAttribute('role', 'status');
  const fallback = el('div', 'b2-fallback'), fallbackInput = el('input'), fallbackDone = el('button', 'b2-action', t('control:done'));
  fallbackInput.type = 'text'; fallbackInput.setAttribute('aria-label', t('control:keyboardInput')); fallbackDone.type = 'button'; fallback.append(fallbackInput, fallbackDone); hide(fallback);
  const sheet = el('div', 'b2-sheet'); hide(sheet); sheet.setAttribute('role', 'dialog'); sheet.setAttribute('aria-modal', 'true');
  surface.append(overlay, secret); document.body.append(fallback, note, sheet);
  // pending: the dialog / file chooser / select still open on the page. Not shown while the video is view-only (the agent's tab before
  // take-over); refresh() shows it after take-over and hides it again if the tab goes back to the agent.
  let fields = [], focused = null, active = overlay, previousFocus = null, sheetView = null, alive = true, pending = null;
  const post = value => { try { Promise.resolve(send(value)).catch(onError); } catch (error) { onError(error); } };
  const composition = createCompositionInput(post);
  const sentinel = '\u200b';
  const prepare = input => { input.value = sentinel; input.setSelectionRange?.(1, 1); };
  const disposers = [];
  const listen = (node, type, handler, options) => { node.addEventListener(type, handler, options); disposers.push(() => node.removeEventListener(type, handler, options)); };
  for (const input of [overlay, secret, fallbackInput]) {
    listen(input, 'compositionstart', () => composition.start());
    listen(input, 'compositionupdate', event => composition.update(event.data ?? ''));
    prepare(input);
    listen(input, 'compositionend', event => { composition.end(event.data ?? '', event.timeStamp); prepare(input); });
    listen(input, 'beforeinput', event => {
      if (event.isComposing || composition.composing || !['deleteContentBackward', 'deleteContentForward'].includes(event.inputType)) return;
      if (event.cancelable) { event.preventDefault(); post({ type: 'key', key: event.inputType === 'deleteContentBackward' ? 'Backspace' : 'Delete' }); prepare(input); }
    });
    listen(input, 'input', event => {
      if (composition.composing || event.isComposing) return;
      if (event.inputType === 'deleteContentBackward') post({ type: 'key', key: 'Backspace' });
      else if (event.inputType === 'deleteContentForward') post({ type: 'key', key: 'Delete' });
      else composition.input(event.data ?? input.value.replace(sentinel, ''), { inputType: event.inputType, stamp: event.timeStamp });
      prepare(input);
    });
    listen(input, 'keydown', event => {
      event.stopPropagation(); if (event.isComposing || composition.composing || event.keyCode === 229) return;
      // ⌘/Ctrl の操作（すべて選択・コピー・切り取り）は欄に効かせずページへ送る。V は欄への paste イベントが引き受ける
      const accel = event.ctrlKey || event.metaKey;
      if (accel) {
        const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
        if (key === 'a' || key === 'c' || key === 'x') {
          event.preventDefault();   // 欄の sentinel が手元のクリップボードへ入らないよう、copy・cut を抑える
          if (key === 'a') post({ type: 'key', key: 'a', modifiers: ['accel'] });
          else onCopy?.(key === 'x');
        }
        return;
      }
      if (['Enter', 'Tab', 'Escape', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Backspace', 'Delete'].includes(event.key)) {
        event.preventDefault(); post({ type: 'key', key: event.key, ...(event.shiftKey ? { modifiers: ['shift'] } : {}) });
      }
    });
  }
  function closeSheet(restore = true) {
    const visible = !sheet.hidden;
    setShownOnChange(sheet, false, { kind: 'fast' });
    const view = sheetView;
    sheetView = null;
    view?.dispose();
    if (visible && restore) previousFocus?.focus?.({ preventScroll: true });
    previousFocus = null;
  }
  function showSheet(message) {
    if (!mountSheet) return;
    const back = sheet.hidden ? document.activeElement : previousFocus;
    closeSheet(false);
    previousFocus = back;
    setShownOnChange(sheet, true, { kind: 'fast' });
    sheet.setAttribute('aria-label', message.type === 'select' ? t('control:select') : message.type === 'file' ? t('control:file') : t('control:dialog'));
    const accept = () => { pending = null; closeSheet(); };
    const view = mountSheet(sheet, {
      message,
      onCancel: accept,
      async onAnswer(value) {
        if (sheetView !== view) return;
        await send(value);
        if (sheetView === view) accept();
      },
    });
    sheetView = view;
  }
  function position(field) {
    const rect = getRect(), box = surface.getBoundingClientRect(), metadata = getMetadata();
    if (!rect?.width || !metadata?.deviceWidth) return;
    const scale = rect.width / metadata.deviceWidth;
    Object.assign(active.style, { left: `${rect.left - box.left + field.x * scale}px`, top: `${rect.top - box.top + field.y * scale}px`, width: `${field.width * scale}px`, height: `${Math.max(20, field.height * scale)}px` });
  }
  function focus(field) {
    focused = field;
    if (field && ['file', 'select-one', 'select-multiple'].includes(field.type)) { post({ type: 'field', id: field.id }); return false; }
    if (field && !['text', 'search', 'email', 'url', 'tel', 'number', 'textarea', 'password'].includes(field.type)) { active.blur(); return true; }
    if (field) {
      const next = field.type === 'password' ? secret : overlay; if (next !== active) active.blur(); active = next;
      setShownOnChange(fallback, false, { kind: 'fast' }); position(field); active.inputMode = field.inputMode || (field.type === 'number' ? 'decimal' : 'text'); active.enterKeyHint = field.enterKeyHint || ''; active.focus({ preventScroll: true });
    } else { active.blur(); setShownOnChange(fallback, true, { kind: 'fast' }); fallbackInput.focus({ preventScroll: true }); }
    setShownOnChange(note, Boolean(phone && active === secret && document.activeElement === secret), { kind: 'fast' }); keyboard();
    return true;
  }
  const viewport = globalThis.visualViewport;
  function keyboard() {
    if (!alive) return;
    const bottom = viewport ? viewport.offsetTop + viewport.height : innerHeight;
    fallback.style.bottom = note.style.bottom = `${Math.max(8, innerHeight - bottom + 8)}px`;
    if (!focused || ![overlay, secret, fallbackInput].includes(document.activeElement)) { onPan(0); return; }
    const rect = getKeyboardRect(), metadata = getMetadata();
    const fieldBottom = rect.top + (focused.y + focused.height) * rect.width / (metadata.deviceWidth || rect.width);
    onPan(Math.min(0, bottom - 24 - fieldBottom));
    position(focused);
  }
  if (viewport) { listen(viewport, 'resize', keyboard); listen(viewport, 'scroll', keyboard); }
  // The note sits above the keyboard only while a password field is being typed into.
  listen(secret, 'focus', () => { setShownOnChange(note, Boolean(phone), { kind: 'fast' }); keyboard(); });
  listen(secret, 'blur', () => { setShownOnChange(note, false, { kind: 'fast' }); });
  listen(fallbackDone, 'click', () => { fallbackInput.blur(); setShownOnChange(fallback, false, { kind: 'fast' }); focused = null; onPan(0); });
  return { element: overlay, secret, note, fallback, sheet, focus,
    blur() { active.blur(); },
    beforeTap(point) { const field = fieldAt(fields, point); if (field) return focus(field); focused = null; active.blur(); fallbackInput.blur(); setShownOnChange(fallback, false, { kind: 'fast' }); setShownOnChange(note, false, { kind: 'fast' }); onPan(0); return true; },
    receive(message) {
      if (message?.type === 'fields') { fields = message.fields ?? []; if (focused) { focused = fields.find(field => field.id === focused.id) ?? null; if (focused) position(focused); } }
      else if (['dialog', 'select', 'file'].includes(message?.type)) { pending = message; if (!viewOnly()) showSheet(message); }
      else if (message?.type === 'dismiss') { pending = null; closeSheet(); }
      else if (message?.type === 'keyboard' && !focused) { setShownOnChange(fallback, true, { kind: 'fast' }); }
    },
    refresh() { if (viewOnly()) { if (!sheet.hidden) closeSheet(false); } else if (pending && sheet.hidden) showSheet(pending); },
    reset() { fields = []; focused = null; pending = null; composition.reset(); closeSheet(false); active.blur(); fallbackInput.blur(); setShownOnChange(fallback, false, { kind: 'fast' }); setShownOnChange(note, false, { kind: 'fast' }); onPan(0); },
    destroy() { alive = false; composition.reset(); closeSheet(false); for (const dispose of disposers) dispose(); overlay.remove(); secret.remove(); fallback.remove(); note.remove(); sheet.remove(); onPan(0); },
  };
}
