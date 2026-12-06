// 接続先の管理の面の store が共有する小さな道具（DOM に触らない）。
export function emitter() {
  const listeners = new Set();
  return {
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    emit() { for (const fn of [...listeners]) fn(); },
  };
}
export const desktop = () => Boolean(window.plyDesktop) && !window.plyRemote;
export const openPopup = () => {
  if (desktop()) return null;
  try { const popup = window.open('', '_blank'); if (popup) popup.opener = null; return popup; } catch { return null; }
};
export const closePopup = record => { try { record?.popup?.close?.(); } catch {} if (record) record.popup = null; };
