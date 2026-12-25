import '../lib/source-read-guard.cjs';
process.env.MISSING_AGENT_GROUP = 'recheck';
await import('./missing-agent.mjs');
