import { checkVisualize } from '../lib/visualize-shared.mjs';
export const name = 'visualize-claude';
export const title = 'Claude renders Visualize references without a presentation MCP';
export const serverEnv = { PLEIAD_BACKENDS: 'claude' };
export default (t, ctx) => checkVisualize(t, ctx, 'claude');
