import { z } from 'zod';
import { defineOp } from './registry.mjs';
import { normalizeVoiceSettings } from '../voice/settings.mjs';

export const voiceOps = [
  defineOp({
    whenStopped: 'unavailable',
    id: 'voice.status',
    summary: 'agent:ops.voice.status.summary',
    risk: 'read',
    input: z.object({}),
    output: z.object({
      today: z.object({ callSeconds: z.number() }),
      active: z.number().int(),
      tts: z.object({
        supported: z.boolean(), activeModel: z.string(), phase: z.string(), preparing: z.boolean(),
        percent: z.number().optional(), reason: z.string().optional(),
        downloadBytes: z.number(), fallbackBytes: z.number(), cloud: z.boolean().optional(),
      }),
      stt: z.object({
        supported: z.boolean(), activeModel: z.string(), phase: z.string(), preparing: z.boolean(),
        percent: z.number().optional(), reason: z.string().optional(), downloadBytes: z.number(),
      }),
      settings: z.object({}).passthrough(),
    }),
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['voice', 'status'] } },
    handler: async (ctx) => {
      const status = await ctx.voice.status();
      return { ...status, settings: normalizeVoiceSettings((await ctx.prefs?.())?.voice) };
    },
  }),
];
