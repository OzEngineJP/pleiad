// 承認モードの既定と、外したモードの寄せ先。サーバー（core/modes.mjs が再び書き出す）と画面で同じものを使う。

/**
 * 何も選んでいない会話が始まるモード: isDefault の印 → Bypass（範囲が全部で、人に聞かない。docs/specs/host.md「設定の範囲」）
 * → default → 先頭。人が選んで保存したモードはこれより先に使う（core/server.mjs の resolveMode）。
 */
export const defaultModeOf = (modes) => {
  const ids = Object.keys(modes ?? {});
  return ids.find((id) => modes[id]?.isDefault === true)
    ?? ids.find((id) => modes[id]?.scope === "full" && modes[id]?.autonomy === "never")
    ?? (ids.includes("default") ? "default" : ids[0]) ?? "";
};

/** 保存されたモード名を今のモードに直す（外したモードは aliases で近いものへ）。直せなければ null */
export const knownModeOf = (modes, mode) => {
  if (typeof mode !== "string" || !modes) return null;
  if (Object.hasOwn(modes, mode)) return mode;
  return Object.keys(modes).find((id) => modes[id]?.aliases?.includes(mode)) ?? null;
};

/**
 * 画面で使うモード。選んだもの → 外したモードなら近いもの → 何も選んでいなければ始まりのモード。
 * 知らない値は default（無ければ先頭）へ落とす。始まりのモードは強いもの（クラウドの Pleiad Agent の全部許可）でありうるので、
 * 知らない値をそこへ落とさない。
 */
export const pickMode = (modes, mode) => {
  const known = knownModeOf(modes, mode);
  if (known) return known;
  if (mode == null || mode === "") return defaultModeOf(modes);
  const ids = Object.keys(modes ?? {});
  return ids.includes("default") ? "default" : ids[0] ?? "";
};
