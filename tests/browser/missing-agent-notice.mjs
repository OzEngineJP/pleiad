import '../lib/source-read-guard.cjs';
process.env.MISSING_AGENT_GROUP = 'notice';
await import('./missing-agent.mjs');
