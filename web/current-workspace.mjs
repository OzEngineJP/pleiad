// 画面が今選んでいるワークスペース（会話の workspaceId と同じ形。個人は null）。
// workspace-pages の切り替えが読めたときに写し、脇の複数ホストへの fanout と状態の好みが使う。
let current = null;
let ready = false;
// ワークスペースの切り替えを登録したか。登録の無い画面（scope を持つ埋め込みなど）は、待つ一覧が無いので従来どおり送ってよい。
// scope がある接続は、受け側が scope でワークスペースを決める。
let watched = false;
const listeners = new Set();

function read(workspaces) {
  const state = workspaces?.getState?.();
  const item = state?.items?.find((x) => x?.id === state.current);
  return item?.kind === 'personal' ? null : (typeof state?.current === 'string' && state.current ? state.current : null);
}

/** workspace-pages の切り替えを登録する。client ごとに 1 回呼ばれる。戻り値で登録を外せる */
export function watchCurrentWorkspace(workspaces) {
  watched = true;
  const update = () => {
    // 一覧を読み終えるまで（loading）は「個人」と決めつけない。答えられなかった（unavailable）ときも、
    // 個人か組織か分からないので ready にしない（workspaceClaim は {} のまま、ほかのホストへは送らない）
    const nextReady = workspaces?.getState?.()?.status === 'ready';
    const next = nextReady ? read(workspaces) : null;
    // current が null から null のままでも、ready になったことは知らせる（送らなかった読みと修復をやり直すため）
    const changed = next !== current || nextReady !== ready;
    ready = nextReady;
    current = next;
    if (!changed) return;
    for (const listener of [...listeners]) listener(current);
  };
  update();
  return workspaces?.subscribe?.(update) ?? (() => {});
}

/** 今のワークスペース（個人は null。まだ読めていないときも null） */
export function currentWorkspaceId() {
  return current;
}

/**
 * 状態の操作（statuses.*・setStatusIcon・createStatus・renameStatus・listStatuses）に添える、どのワークスペースの表かの印。
 * scope の無い PC 同士の接続は、受け側が今選んでいるワークスペースではなく、この値に従う（core/remote/browser-workspace.mjs の resolveStatusWorkspace）。
 * 切り替えがまだ読めていないときは添えない（受け側は、画面なら選択に、端末なら個人に従う）。
 */
export function workspaceClaim() {
  return ready ? { workspaceId: current } : {};
}

/** ワークスペースの切り替えが一度でも読めたか */
export function currentWorkspaceReady() {
  return !watched || ready;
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
