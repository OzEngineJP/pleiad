// 画面が今選んでいるワークスペース（会話の workspaceId と同じ形。個人は null）。
// workspace-pages の切り替えが読めたときに写し、脇の複数ホストへの fanout と状態の好みが使う。
let current = null;
let ready = false;
const listeners = new Set();

function read(workspaces) {
  const state = workspaces?.getState?.();
  const item = state?.items?.find((x) => x?.id === state.current);
  return item?.kind === 'personal' ? null : (typeof state?.current === 'string' && state.current ? state.current : null);
}

/** workspace-pages の切り替えを登録する。client ごとに 1 回呼ばれる。戻り値で登録を外せる */
export function watchCurrentWorkspace(workspaces) {
  const update = () => {
    const next = read(workspaces);
    ready = true;
    if (next === current) return;
    current = next;
    for (const listener of [...listeners]) listener(current);
  };
  update();
  return workspaces?.subscribe?.(update) ?? (() => {});
}

/** 今のワークスペース（個人は null。まだ読めていないときも null） */
export function currentWorkspaceId() {
  return current;
}

/** ワークスペースの切り替えが一度でも読めたか */
export function currentWorkspaceReady() {
  return ready;
}

export function onCurrentWorkspace(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Plus のホストの行が、そのワークスペースで使えるか。組織では、その組織へ共有している行だけ（分からない行は送らない）。個人は自分のホストの一覧なので全部残す */
export function hostInWorkspace(target, workspaceId) {
  if (!workspaceId) return true;
  if (!Array.isArray(target?.workspaces)) return false;
  const wanted = workspaceId.toLowerCase();
  return target.workspaces.some((w) => typeof w?.tenantId === 'string' && w.tenantId.toLowerCase() === wanted);
}
