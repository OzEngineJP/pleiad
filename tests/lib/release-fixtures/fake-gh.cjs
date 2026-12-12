const assert = require('node:assert/strict');
const { syncBuiltinESMExports } = require('node:module');

require('node:child_process').execFileSync = (command, args, options) => {
  assert.equal(command, 'gh');
  if (args[1].endsWith('/latest')) return '{"tag_name":"v1.0.0"}';
  if (args[0] === 'api') {
    assert.deepEqual(args.slice(2), ['--jq', '[.[] | {tag_name, draft}]']);
    assert.ok(options.maxBuffer >= 16 * 1024 * 1024);
    return '[{"tag_name":"v1.0.0","draft":false}]';
  }
  assert.deepEqual(args.slice(0, 3), ['release', 'download', 'v1.0.0']);
  return JSON.stringify({ updateAcceptsUnsigned: process.env.ACCEPT === 'true' });
};
syncBuiltinESMExports();
