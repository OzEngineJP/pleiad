import { z } from 'zod';
import { defineOp } from './registry.mjs';
import { normalizeVoiceSettings } from '../voice/settings.mjs';

export const voiceOps = [
  defineOp({
    id: 'voice.status',
    summary: 'agent:ops.voice.status.summary',
    risk: 'read',
    input: z.object({}),
    output: z.object({
      today: z.object({ callSeconds: z.number() }),
      active: z.number().int(),
      settings: z.object({}).passthrough(),
    }),
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['voice', 'status'] } },
    handler: async (ctx) => {
      const status = await ctx.voice.status();
      return { ...status, settings: normalizeVoiceSettings((await ctx.prefs?.())?.voice) };
    },
  }),
];
