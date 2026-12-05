// 同期で運ぶ設定の口（targets.mjs の settings）。defineSetting の定義（core/ops/settings.mjs）の read・normalize・write を通す。
//
//   運ぶのは sync の設定（sync: false・読むだけのものは運ばない）のうち、アカウントの範囲に置けるもの（core/settings-scope.mjs の表）の、
//     アカウントの層の値だけ。この PC・フォルダーの層は読まず、書かない（PC ごとに変えた値はほかの PC へ行かず、ほかの PC からも変わらない）
//   アカウントの層に値が無い（既定の値と同じを含む）ものは運ばない
//   受けた値は画面や AI からの変更（settings.set の scope: account）と同じ検査（schema・normalize）を通してから書く。
//     通らない値（この PC に無いエージェント・モデルなど）は書かない
//   既定に戻す（消した項目を受けた）: アカウントの層からその設定のキーを外す（settings.reset の scope: account と同じ）
//   設定の範囲の移行が済んでいない（層が無い）ときは list が投げ、その回は止まる（頂を読んで運ぶと、この PC の値をアカウントの値として配ってしまう）
import { stableStringify } from '../../ops/registry.mjs';
import { accountSettingCtx } from '../../ops/settings.mjs';
import { ACCOUNT, allowedScopes, scoped } from '../../settings-scope.mjs';

const same = (a, b) => stableStringify(a) === stableStringify(b);

/** 同期で運ぶ設定か（運ぶ設定の一覧の決まり。tests/unit/ops-settings.mjs の表と同じ判断に、アカウントの範囲を足したもの） */
export const syncedSetting = s => Boolean(s.sync) && !s.readOnly && allowedScopes(s.prefKeys).includes(ACCOUNT);

/**
 * @param {object} o
 * @param {object[]} o.settings  defineSetting の結果の一覧
 * @param {() => object} o.ctx   設定の read・write に渡す ctx（server.mjs の opsDeps と同じ形）
 * @param {(keys: string[]) => void} [o.onWritten] 書いたあと（画面へ配る）
 * @param {(line: string) => void} [o.log]
 */
export function createSyncSettings({ settings, ctx, onWritten = () => {}, log = () => {} }) {
  const synced = new Map(settings.filter(syncedSetting).map(s => [s.key, s]));

  /** 設定の ctx（層が無ければ投げる） */
  async function baseCtx() {
    const c = ctx();
    if (!scoped(await c.prefs?.())) throw Object.assign(new Error('settings scopes are not migrated yet'), { code: 'not_migrated' });
    return c;
  }
  /** アカウントの層で読み書きする ctx */
  const accountCtx = async s => accountSettingCtx(await baseCtx(), s);

  async function list() {
    const base = await baseCtx();
    const out = [];
    for (const s of synced.values()) {
      let value;
      try { value = await s.read(accountSettingCtx(base, s)); } catch { continue; }
      if (value === undefined || value === null || same(value, s.default)) continue;
      out.push({ key: s.key, value });
    }
    return out;
  }

  /** 検査して書く。通らなければ false */
  async function apply(s, c, value) {
    const schema = s.writeSchema ?? (s.normalize ? null : s.schema);
    if (schema) {
      const parsed = schema.safeParse(value);
      if (!parsed.success) return false;
      value = parsed.data;
    }
    const before = (await s.read(c)) ?? s.default;
    const done = s.normalize ? await s.normalize(c, value, { before }) : { after: value };
    await s.write(c, done.arg ?? done.after, { before });
    return true;
  }

  async function write(key, value) {
    const s = synced.get(key);
    if (!s) return false;
    try {
      if (!(await apply(s, await accountCtx(s), value))) { log(`sync: setting not applied (${key})`); return false; }
    } catch (e) {
      log(`sync: setting not applied (${key}: ${e?.code ?? 'error'})`);
      return false;
    }
    onWritten([key]);
    return true;
  }

  async function reset(key) {
    const s = synced.get(key);
    if (!s) return false;
    try {
      await (await baseCtx()).writes.reset({ scope: ACCOUNT }, s.prefKeys, undefined);
    } catch (e) {
      log(`sync: setting not reset (${key}: ${e?.code ?? 'error'})`);
      return false;
    }
    onWritten([key]);
    return true;
  }

  return { list, write, reset, has: key => synced.has(key) };
}
