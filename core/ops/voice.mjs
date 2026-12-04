// voice.*: 通話モード（core/voice/、docs/specs/web.md）の状態。キーの登録・選び直しは human-only の WS コマンド（setApiKey・setApiKeyUse。秘密の値）で、ここには出さない。
// hasKey は通話に使うキーを選んでいるか、keyRef は選んだキーの id（設定 › API キー）。
// 設定（モデル・声・上限）は settings.set の voice（core/ops/settings.mjs）。
import { z } from 'zod';
import { defineOp } from './registry.mjs';
import { normalizeVoiceSettings } from '../voice/settings.mjs';
import { plusIdentityShown } from './plus.mjs';

export const voiceOps = [
  // 設定 › 通話の画面と、AI が「通話が使えるか・今日どれだけ使ったか」を見るための読み取り。キーそのものは返さない（hasKey だけ）
  defineOp({
    id: 'voice.status',
    summary: 'agent:ops.voice.status.summary',
    risk: 'read',
    input: z.object({}),
    output: z.object({
      hasKey: z.boolean(),
      keyRef: z.string().nullable().optional(),
      via: z.enum(['plus', 'key']).nullable().optional(),
      plus: z.object({}).passthrough().nullable().optional(),
      storage: z.object({ encrypted: z.boolean(), backend: z.string().optional(), reason: z.string().optional(), cause: z.string().optional() }).nullable(),
      today: z.object({ callSeconds: z.number(), sttSeconds: z.number(), ttsChars: z.number() }),
      active: z.number().int(),
      settings: z.object({}).passthrough(),
    }),
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['voice', 'status'] } },
    // plus は Plus の行（メールを含む）。agent には名指しする欄を伏せる（core/ops/plus.mjs）
    handler: async (ctx) => {
      const status = await ctx.voice.status();
      return { ...status, plus: plusIdentityShown(ctx, status?.plus), settings: normalizeVoiceSettings((await ctx.prefs?.())?.voice) };
    },
  }),
];
