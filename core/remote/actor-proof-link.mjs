// つないだままのメンバーのブラウザーが、期限の半分ほどで取り直した「使った人の証」を今の接続のままホストへ渡す口。
// ブラウザー（web/remote/actor-proof-refresh.mjs）は同じチャンネルに POST /_remote/actor-proof の http の流れを開き、頭の actorProof に新しい証を載せる。
// 接続口（connector.mjs）はローカルのサーバーへ転送せずここで受け、plus-link の refreshActorProof が受け入れのときと同じ確かめをして、
// その接続の今の証の札を差し替える。通れば 204、通らなければ 403（前の札のまま。ブラウザーは時間を置いて取り直す）。
// 中身（証・uid・札）は記録に出さない。

export { ACTOR_PROOF_PATH } from '../../web/remote/actor-proof-refresh.mjs';

/**
 * @param {object} stream  チャンネルの http の流れ（request.actorProof に証）
 * @param {object} scope   その接続の受け入れの範囲（メンバーのブラウザーだけ）
 * @param {(scope: object, token: string) => Promise<boolean>|boolean} refresh
 */
export async function serveActorProof(stream, scope, refresh) {
  const token = stream.request?.actorProof;
  const ok = typeof token === 'string' && token.length > 0 && token.length <= 8192
    && await Promise.resolve().then(() => refresh(scope, token)).catch(() => false) === true;
  if (stream.destroyed) return;
  await stream.respond({ status: ok ? 204 : 403, headers: {} });
  await stream.end();
}
