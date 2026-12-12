// 設定が同じ試験は続けて実行する。履歴を読む acceptance は、別設定の ux などが会話を作った後にする。
export function serverKey({ serverEnv = {} }) {
  return JSON.stringify(serverEnv, Object.keys(serverEnv).sort());
}

export function orderCases(cases) {
  const groups = new Map();
  for (const mod of cases) {
    const key = serverKey(mod);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(mod);
  }
  const priority = mod => mod.name === "disconnect" ? 2 : mod.name === "acceptance" ? 1 : 0;
  const rank = group => Math.max(...group.map(priority));
  return [...groups.values()].sort((a, b) => rank(a) - rank(b))
    .flatMap(group => group.sort((a, b) => priority(a) - priority(b)));
}
