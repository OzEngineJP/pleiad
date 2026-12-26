// Plus のアカウントの読み方。個人の契約の見分けと、表示名（GET /session の user.displayName、PATCH /session/profile）。
// Plus の本文が保存に成功したあと ctx.profileChanged({ displayName }) で知らせてくる値は、ここで検査してから使う。

/** 個人の契約の見分け。grace は読むだけの猶予中、ended は契約が終わった、active は契約中、none は契約なし */
export function personalPlan(account) {
  const { personalAccess: access, billing, status } = account ?? {};
  if (access?.mode === 'read_only') return 'grace';
  if (access?.mode === 'blocked' && access.reason !== 'never_used') return 'ended';
  return status === 'plus' && billing?.state !== 'invited' ? 'active' : 'none';
}

/** 人が画面から個人の保存先へ送れない理由。チームや PC・自分のサーバーには掛けない。 */
export function personalWriteBlock(kind, expired, plan) {
  if (kind !== 'plus') return null;
  return expired ? 'placeExpired' : plan === 'grace' ? 'placeGrace' : null;
}

/** 表示名の長さの上限（Plus の PATCH /session/profile と同じ 1〜40 文字。サロゲートペアは 1 文字と数える） */
export const DISPLAY_NAME_MAX = 40;

/**
 * 表示名として使える値だけを、trim した文字列で返す。文字列でない・空・41 文字以上は undefined（捨てる）。
 * 古い Plus（displayName を返さない応答）や不正な値のときに undefined になる。人に見せる名前は personName を使う（メールの @ より前へ戻す）。
 */
export function validDisplayName(value) {
  if (typeof value !== 'string') return undefined;
  const name = value.trim();
  const length = Array.from(name).length;
  return length >= 1 && length <= DISPLAY_NAME_MAX ? name : undefined;
}

/**
 * メールアドレスの @ より前（Plus の emailLocalPart と同じ。先頭の 64 文字まで）。ドメインやアドレスそのものは返さない。
 * 文字列でない・@ より前が空なら undefined。
 */
export function emailLocalPart(email) {
  if (typeof email !== 'string') return undefined;
  return Array.from(email.trim().split('@')[0]).slice(0, 64).join('').trim() || undefined;
}

/**
 * 人に見せる名前の決まり（画面ごとに決めない。名前を出すところはすべてこれを通す）:
 * 本人が決めた名前（Plus の displayName。初期値は Google のアカウント名）→ 無ければメールの @ より前 → どちらも無ければ ''。
 * メールアドレスそのものは返さない。
 * @param {{ displayName?: unknown, email?: unknown }} [person]
 * @returns {string}
 */
export function personName({ displayName, email } = {}) {
  return validDisplayName(displayName) ?? emailLocalPart(email) ?? '';
}

/** 名前を変えられなかった理由。code は ui.json の app.frame.name.errors.<code>（tooLong・invalid・failed） */
export class ProfileError extends Error {
  constructor(code) {
    super(code);
    this.name = 'ProfileError';
    this.code = code;
  }
}

/**
 * デスクトップ版の名前の口。core の WS（plusProfileSet）で変える。空・空白だけなら null を送って初期値に戻す。
 * @param {(command: string, args?: object) => Promise<any>} request  WS の要求（失敗は投げる。e.code があれば使う）
 * @param {(displayName: string | undefined) => void} changed  変えたあと（状態の出来事を待たずに表示を変える。Plus が返した今の名前）
 */
export function desktopProfileActions(request, changed) {
  return {
    async setName(value) {
      const typed = typeof value === 'string' ? value.trim() : '';
      if (typed && !validDisplayName(typed)) throw new ProfileError('tooLong');
      let result;
      try { result = await request('plusProfileSet', { displayName: typed || null }); }
      catch (error) { throw new ProfileError(error?.code === 'bad_request' ? 'invalid' : 'failed'); }
      changed(validDisplayName(result?.displayName));
    },
  };
}

/**
 * スマホのアプリ（Plus 経由のホストの殻）の名前の口。殻の window.plyRemote.account.profile.set が
 * デスクトップと同じ PATCH /v1/account/profile を呼び、{ displayName } か { status }（Plus の HTTP の状態。届かなければ 0）を返す。
 * 規則はデスクトップと同じ（空・空白だけは null を送って初期値に戻す。41 文字以上は送らない）。
 * @param {{ set: (displayName: string | null) => Promise<{ displayName?: unknown, status?: number } | null | undefined> }} bridge
 * @param {(displayName: string | undefined) => void} changed  変えたあと（Plus が返した今の名前）
 */
export function mobileProfileActions(bridge, changed) {
  return {
    async setName(value) {
      const typed = typeof value === 'string' ? value.trim() : '';
      if (typed && !validDisplayName(typed)) throw new ProfileError('tooLong');
      let result;
      try { result = await bridge.set(typed || null); }
      catch { throw new ProfileError('failed'); }
      if (!result || typeof result !== 'object' || !('displayName' in result)) {
        throw new ProfileError(result?.status === 400 ? 'invalid' : 'failed');
      }
      changed(validDisplayName(result.displayName));
    },
  };
}
