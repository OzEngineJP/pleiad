import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { parse } from 'yaml';

export const name = 'desktop-rollout';
export const title = 'Signed desktop drafts require integration on the packaged tag commit';

async function jobs(file) {
  const workflow = parse(await readFile(new URL(`../../.github/workflows/${file}.yml`, import.meta.url), 'utf8'));
  assert.deepEqual(workflow.permissions, { contents: 'read' });
  assert.equal(workflow.concurrency.group, 'desktop-release');
  return workflow.jobs;
}

export default async function(t) {
  const release = await jobs('desktop-release');
  const { source, integration, publish } = await jobs('desktop-rollout');
  const sha = '${{ needs.source.outputs.source_sha }}';
  assert.deepEqual(source.steps, release.source.steps);
  assert.equal(source.steps[1].with.ref, 'refs/tags/${{ inputs.tag }}');
  assert.match(source.steps.at(-1).run, /HEAD\^\{commit\}/);
  assert.equal(release.package.needs, 'source');
  assert.deepEqual(release.draft.needs, ['source', 'package']);
  for (const job of [release.package, release.draft]) {
    assert.equal(job.steps.find(s => s.uses?.startsWith('actions/checkout@')).with.ref, sha);
  }
  const draft = release.draft.steps.at(-1);
  assert.equal(draft.env.SOURCE_SHA, sha);
  assert.match(draft.run, /FETCH_HEAD\^\{commit\}.*"\$SOURCE_SHA"[\s\S]*--arg sourceCommit "\$SOURCE_SHA".*BUILD-INFO\.json[\s\S]*release-artifacts[\s\S]*release-publish\.mjs draft/);
  t.ok('Packaging and draft metadata use the same pinned tag commit', true);

  assert.equal(source.if, "inputs.operation == 'publish'");
  assert.deepEqual(integration, {
    needs: 'source', permissions: { contents: 'read', actions: 'read' },
    uses: './.github/workflows/test.yml', with: { source_sha: sha },
  });
  assert.deepEqual(publish.needs, ['source', 'integration']);
  assert.equal(publish.environment, 'desktop-release');
  assert.equal(publish.if, "!cancelled() && (inputs.operation == 'rollout' || " +
    "(inputs.operation == 'publish' && needs.source.result == 'success' && " +
    "needs.integration.result == 'success' && needs.source.outputs.source_sha != '' && " +
    "needs.integration.outputs.verified_sha == needs.source.outputs.source_sha))");
  const step = publish.steps.at(-1);
  assert.deepEqual(step.env, { SOURCE_SHA: sha, VERIFIED_SHA: '${{ needs.integration.outputs.verified_sha }}' });
  const gate = step.run.split('if [[ "$OPERATION" == publish ]]; then')[1];
  assert.match(gate, /"\$VERIFIED_SHA" == "\$SOURCE_SHA"/);
  assert.match(gate, /--arg sha "\$SOURCE_SHA"[\s\S]*sourceCommit == \$sha.*BUILD-INFO\.json/);
  assert.match(gate, /git fetch .*"refs\/tags\/\$RELEASE_TAG"\s+test .*FETCH_HEAD\^\{commit\}.*"\$SOURCE_SHA"\s+fi\s+node scripts\/release-publish\.mjs "\$OPERATION"/);
  t.ok('Only rollout skips integration and the final draft and tag checks', true);
}
