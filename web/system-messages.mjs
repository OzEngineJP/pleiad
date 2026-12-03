/** 経過の字（3s・2m 05s） */
export function elapsedText(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
}

/** 0 以外の終了コードが分かっている（✕ 失敗の形にする） */
export const shellFailed = (m) => m?.kind === "shell" && !m.running && Number.isInteger(m.exitCode) && m.exitCode !== 0;
