import { t } from './i18n.mjs';

/** Keep the current request visible until the user decides or the host withdraws it. */
export function watchPlusApproval(source, render) {
  let current = null;
  let busy = false;
  let note = '';
  let nextNote = '';
  let active = true;

  function paint() {
    const list = source.getSnapshot().sync.sync?.approvals;
    const next = Array.isArray(list)
      ? list.find(a => a.hostId === current?.hostId && a.code === current?.code) ?? list[0]
      : null;
    if (next?.hostId !== current?.hostId || next?.code !== current?.code) {
      current = next ?? null;
      busy = false;
      note = nextNote;
      nextNote = '';
    }
    render(current && { request: current, note, busy, decide });
  }

  async function decide(approval, yes) {
    if (!active || busy || current !== approval) return;
    busy = true;
    note = '';
    paint();
    try {
      const out = await source.decideApproval(approval, yes);
      if (!active) return;
      if (current === approval) {
        busy = false;
        if (yes && out?.shared === false && out.reason === 'changed') nextNote = t('settings.plus.syncApprove.changed');
      }
      source.publishApproval();
    } catch (error) {
      if (!active || current !== approval) return;
      note = error.message;
      busy = false;
      paint();
    }
  }

  const unsubscribe = source.subscribe(paint);
  paint();
  return () => { active = false; unsubscribe(); };
}
