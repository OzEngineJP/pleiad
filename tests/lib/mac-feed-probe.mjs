// 新しい id の mac の版が「実際にどの feed のファイルを読みに行くか」を、本物の electron-updater の provider の getLatestVersion() を
// 偽の HTTP（executor）で動かして確かめる道具。getDefaultChannelName() を直接呼ばず、updater.channel・プレリリースの名前から
// provider が自分で名前を決める経路（GitHubProvider.channel・getCustomChannelName・fallback）を通す。
import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { stringify } from 'yaml';

const require = createRequire(import.meta.url);
const { prepareUpdateCheck } = require('../../desktop/update-auth.cjs');

const FEED_YAML = 'version: 0.50.0\nfiles:\n  - url: Pleiad-0.50.0-arm64-mac.zip\n    sha512: AAAA\n    size: 1\npath: Pleiad-0.50.0-arm64-mac.zip\nsha512: AAAA\n';
// 配布先に並べておく feed（どれが選ばれたかを見分けるために、新旧・channel の名前を全部置く）
const ASSETS = ['latest-mac.yml', 'beta-mac.yml', 'alpha-mac.yml', 'pleiad-mac.yml', 'pleiad-beta-mac.yml', 'pleiad-alpha-mac.yml', 'pleiad-nightly2-mac.yml'];

function atom(tag) {
  return `<?xml version="1.0" encoding="UTF-8"?><feed xmlns="http://www.w3.org/2005/Atom"><entry><link rel="alternate" type="text/html" href="https://github.com/example/releases/releases/tag/${tag}"/><title>${tag}</title><content type="html">notes</content></entry></feed>`;
}

/**
 * @returns {Promise<string[]|null>} 読みに行った feed のファイル名（順番どおり）。setFeedURL を呼ばない（標準の provider のまま）なら null
 */
export async function probeFeedFiles({ dir, isPrivate, macNewId, updaterChannel = null, allowPrerelease = false, tag = 'v0.50.0', channel, configChannel, token = 'x' }) {
  const configFile = path.join(dir, `app-update-${Math.random().toString(36).slice(2)}.yml`);
  await fs.writeFile(configFile, stringify({ provider: 'github', owner: 'example', repo: 'releases', private: isPrivate, ...(configChannel ? { channel: configChannel } : {}) }));
  let feed = null;
  await prepareUpdateCheck({ setFeedURL(value) { feed = value; } }, configFile,
    { env: token ? { GH_TOKEN: token } : {}, platform: 'linux', run: async () => { throw new Error('no cli'); } },
    { macNewId, ...(channel ? { channel } : {}) });
  if (!feed) return null;
  const read = [];
  const executor = {
    async request(options) {
      const pathname = String(options.path ?? '').split('?')[0];
      if (pathname.endsWith('.atom')) return atom(tag);
      if (/\/releases\/latest$/.test(pathname)) return JSON.stringify({ tag_name: tag, draft: false, assets: ASSETS.map((name, i) => ({ name, url: `https://api.github.com/repos/example/releases/releases/assets/${i}` })) });
      if (/\/releases$/.test(pathname)) return JSON.stringify([{ tag_name: tag, draft: false, prerelease: /-/.test(tag), assets: ASSETS.map((name, i) => ({ name, url: `https://api.github.com/repos/example/releases/releases/assets/${i}` })) }]);
      const asset = /\/releases\/assets\/(\d+)$/.exec(pathname);
      if (asset) { read.push(ASSETS[Number(asset[1])]); return FEED_YAML; }
      const download = /\/releases\/download\/[^/]+\/([^/]+)$/.exec(pathname);
      if (download) { read.push(download[1]); return FEED_YAML; }
      throw new Error(`unexpected request: ${pathname}`);
    },
  };
  const updater = { channel: updaterChannel, allowPrerelease, allowDowngrade: false, currentVersion: { version: '0.49.0', raw: '0.49.0' }, fullChangelog: false };
  const provider = new feed.updateProvider(feed, updater, { platform: 'darwin', executor });
  await provider.getLatestVersion();
  return read;
}
