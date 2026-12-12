// モデルの利用を認証切れで断られた場合の、サーバーから画面への応答を試す。
import { backend } from '../../../core/backends/fake.mjs';

backend.runTurn = async ({ emit }) => {
  emit({ type: 'turnResult', outcome: 'error', code: 'actor_proof_required', error: 'model refused' });
};
await import('../../../core/server.mjs');
