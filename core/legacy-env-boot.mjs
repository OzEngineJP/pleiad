// core/server.mjs の最先頭で import し、他のモジュール（server-log-boot・i18n・store 等）が
// 読み込み時に process.env.PLEIAD_* を読むより前に、旧名の環境変数（AGENT_HOST_*・PLY_*）を写す。
import { adoptLegacyEnv } from './legacy-names.mjs';

import { settleDataDir } from './paths.cjs';

export const adoptedLegacyEnv = adoptLegacyEnv(process.env);

// server.mjs 本文では store.mjs がすでに置き場を決めている。先頭の import で移す。
// desktop から起こした場合は親が決定済みの環境変数を渡すので何もしない。
settleDataDir();
