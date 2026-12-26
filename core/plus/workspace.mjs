import { createHash, randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { inspectFile, readBounded } from '../file-preview.mjs';
import { OpError, stableStringify } from '../ops/registry.mjs';
import { PlusError } from './client.mjs';
import { createPlusWorkspacePages, listWorkspaceTenants, relayErrorOf } from './workspace-pages.mjs';
import { workspaceItem } from './workspace-operations.mjs';
import { isPersonalKind } from '../../web/workspace-key.mjs';
import { localAgent, localScreen, PLUS_ONLY_SCREEN } from '../workspace-data/agent.mjs';
import { readMoved } from '../workspace-data/moved.mjs';
import { isKnownBlock } from '../workspace-data/document.mjs';
import { writeMarkdown } from '../workspace-data/markdown.mjs';
import { REUSED } from '../workspace-data/move.mjs';

const TEAM_ONLY = 'This conversation is restricted to its organization.';
const NO_PC = 'This host keeps no pages on this PC.';
const PLUS_ONLY = 'Comments, sharing, people and storage are on Pleiad Plus only.';
const READ_ONLY = 'This workspace can only be read: its Pleiad Plus contract ended.';
// The list operations return the location with each entry.
const LISTS = new Set(['listPages', 'listDatabases']);
// addAttachment の path で読むファイルの上限（会話への添付と同じ 100 MB）と、拡張子から決める種類
const ATTACHMENT_FILE_LIMIT = 100 * 1024 * 1024;
const MEDIA_TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.avif': 'image/avif', '.svg': 'image/svg+xml', '.pdf': 'application/pdf', '.txt': 'text/plain', '.md': 'text/markdown',
  '.csv': 'text/csv', '.json': 'application/json', '.zip': 'application/zip', '.mp4': 'video/mp4', '.mp3': 'audio/mpeg' };

/** Plus's and this PC's errors in the names the AI's workspace operations use */
const agentError = error => {
  if (error instanceof OpError) return error;
  const relay = relayErrorOf(error);
  if (relay?.code === 'READ_ONLY' || relay?.message === 'workspace_read_only') return new OpError('WORKSPACE_READ_ONLY', READ_ONLY);
  if (relay?.code === 'FORBIDDEN' && relay.message === 'not_plus') return new OpError('PLUS_REQUIRED', 'This is a Pleiad Plus feature.');
  if (relay?.code === 'CONFLICT' && relay.message === REUSED) return new OpError('REQUEST_ID_REUSED', REUSED);
  const code = { FORBIDDEN: 'WORKSPACE_FORBIDDEN', UNAUTHORIZED: 'WORKSPACE_SIGN_IN_REQUIRED',
    CONFLICT: 'WORKSPACE_CONFLICT', UNAVAILABLE: 'WORKSPACE_UNAVAILABLE' }[relay?.code] ?? relay?.code;
  return code ? new OpError(code, relay.detail ?? relay.message) : error;
};

const tagged = (items, place) => Array.isArray(items) ? items.map(item => ({ ...item, place })) : items;

function pcUserName() {
  try { return os.userInfo().username || 'PC'; } catch { return 'PC'; }
}

/**
 * Personal operations use the current page location. Organizations always use Plus.
 *
 * local        — () => an open store (openWorkspaceStore), closed after each call; leave it out where the host keeps no pages
 * placeStatus — the same status() used by place.status. ownPages returns the page client for the current connection.
 * onPlusWrite  — (operation, input) => called before each operation goes to Plus (the host pins the notetaker voice files
 *                whose refs it carries: core/voice/notes-voices.mjs). Throwing stops the write
 * fileAccess   — sessionId => the host's file access policy (core/file-preview.mjs inspectFile), for addAttachment's path
 * movedPageIds — id => the ids a personal page from before a move has now (core/place/move.mjs). Reads by the old id follow them
 */
export function createWorkspaceOperations({ session, dataDir, workspaceOf, local, placeStatus, ownPages, onPlusWrite, fileAccess, movedPageIds, clock = () => new Date() }) {
  const relays = new Map();

  async function request(path, body, expectedUid, headers) {
    try {
      return await session.client.request('POST', path, { body, headers, expectedUid });
    } catch (error) {
      if (!(error instanceof PlusError)) throw error;
      const code = {
        unauthenticated: 'WORKSPACE_SIGN_IN_REQUIRED',
        no_personal_workspace: 'NO_PERSONAL_WORKSPACE',
        workspace_read_only: 'WORKSPACE_READ_ONLY',
        not_plus: 'PLUS_REQUIRED',
      }[error.code] ?? ({
        400: 'INVALID',
        403: 'WORKSPACE_FORBIDDEN',
        404: 'NOT_FOUND',
        409: error.message === 'request_id_reused' ? 'REQUEST_ID_REUSED'
          : error.message === 'workspace_read_only' ? 'WORKSPACE_READ_ONLY' : 'WORKSPACE_CONFLICT',
      })[error.status] ?? 'WORKSPACE_UNAVAILABLE';
      throw new OpError(code, code === 'WORKSPACE_CONFLICT' ? 'The page or block changed. Run workspace.readPage before editing again.'
        : code === 'WORKSPACE_READ_ONLY' ? READ_ONLY : error.message);
    }
  }

  // ---- this PC ----
  function withLocal(fn) {
    if (!local) throw new OpError('WORKSPACE_UNAVAILABLE', NO_PC);
    const data = local();
    try { return fn(data); } catch (error) { throw agentError(error); } finally { data.close(); }
  }
  // ---- Plus ----
  async function conversation(sessionId, selectedWorkspace) {
    const conversationWorkspace = await workspaceOf(sessionId);
    if (!conversationWorkspace) throw new OpError('NOT_FOUND', 'Conversation not found.');
    if (conversationWorkspace !== 'personal' && selectedWorkspace && selectedWorkspace !== conversationWorkspace) {
      throw new OpError('WORKSPACE_FORBIDDEN', TEAM_ONLY);
    }
    return conversationWorkspace;
  }

  async function scope(sessionId, selectedWorkspace) {
    const { signedIn, uid } = await session.status({ refresh: false });
    if (!signedIn || !uid) throw new OpError('WORKSPACE_SIGN_IN_REQUIRED', 'Sign in to use workspace operations.');
    const conversationWorkspace = await conversation(sessionId, selectedWorkspace);
    return { uid, conversationWorkspace, workspace: selectedWorkspace ?? conversationWorkspace };
  }

  async function list(sessionId, selectedWorkspace) {
    const { uid, conversationWorkspace, workspace } = await scope(sessionId, selectedWorkspace);
    let items;
    try { items = (await listWorkspaceTenants(session.client, uid)).map(workspaceItem); }
    catch (error) { throw agentError(error); }
    if ((await session.status({ refresh: false })).uid !== uid) {
      throw new OpError('WORKSPACE_FORBIDDEN', 'Pleiad Plus account changed');
    }
    items = items.filter(item => conversationWorkspace === 'personal' || item.id === conversationWorkspace);
    const selected = items.find(item => workspace === 'personal' ? isPersonalKind(item.kind) : item.id === workspace);
    return { uid, items, selected };
  }

  async function personalPlace() {
    let current;
    try { ({ current } = await placeStatus()); }
    catch { throw new OpError('WORKSPACE_UNAVAILABLE', 'Cannot read the current page location.'); }
    const place = current?.kind === 'this-pc' ? 'pc' : current?.kind;
    if (!['this-pc', 'server', 'plus'].includes(current?.kind) || (current.link && current.link !== 'ok')
      || (place === 'pc' && !local) || (place === 'server' && !ownPages?.())) {
      throw new OpError('WORKSPACE_UNAVAILABLE', 'The current page location is unavailable.');
    }
    return place;
  }

  async function route(sessionId, selectedWorkspace, requested) {
    const workspace = await conversation(sessionId, selectedWorkspace);
    let personal = workspace === 'personal';
    if (personal && selectedWorkspace && selectedWorkspace !== 'personal') {
      if (!(await session.status({ refresh: false })).signedIn) {
        throw new OpError('WORKSPACE_FORBIDDEN', 'Workspace is unavailable to this account.');
      }
      const { selected } = await list(sessionId, selectedWorkspace);
      if (!selected) throw new OpError('WORKSPACE_FORBIDDEN', 'Workspace is unavailable to this account.');
      personal = isPersonalKind(selected.kind);
    }
    const place = personal ? await personalPlace() : 'plus';
    if (requested && requested !== place) {
      throw new OpError('WORKSPACE_FORBIDDEN', 'The current page location is ' + place + '.');
    }
    return place === 'server' ? { place, personal, server: ownPages() } : { place, personal };
  }

  async function checkLocation(grant) {
    if (grant.personal && (await personalPlace() !== grant.place || (grant.place === 'server' && grant.server !== ownPages()))) {
      throw new OpError('WORKSPACE_UNAVAILABLE', 'The page location changed. Try again.');
    }
  }

  async function plusScreen(sessionId, selectedWorkspace) {
    const { uid, selected } = await list(sessionId, selectedWorkspace);
    if (!selected) throw new OpError('WORKSPACE_FORBIDDEN', 'Workspace is unavailable to this account.');
    return { uid, tenantId: selected.id };
  }

  async function plusPrepare(sessionId, op, input, selectedWorkspace) {
    const { uid, workspace } = await scope(sessionId, selectedWorkspace);
    const sessionRef = createHash('sha256').update(sessionId).digest('hex');
    const digest = createHash('sha256').update(stableStringify(JSON.parse(JSON.stringify(input)))).digest('hex');
    const grant = await request('/v1/workspace-agent/grant', {
      workspace, sessionRef, op, digest, targetId: input.pageId ?? input.databaseId ?? null, expectedUid: uid,
    }, uid);
    return { ...grant, uid };
  }

  // 作ったページ・読んだページを画面で開くリンク（Plus はワークスペースも添える。画面の住所と同じ形）
  function withLink(page, grant) {
    if (!page?.id) return page;
    const hash = '#pleiad/pages/' + page.id;
    return { ...page, link: grant.place !== 'plus' ? hash : '?workspace=' + encodeURIComponent(grant.tenantId) + hash };
  }

  // 親のあるページを作ったら、画面で作るときと同じに、親の本文の blockAt（省くと末尾）へ子ページのブロックを置く。
  // 同じ requestId でやり直したときは、もう置いてあれば置かない。間に親が変わったら 1 度だけ読み直す
  async function placeChildPage(one, parentId, pageId, blockAt) {
    for (let attempt = 0; ; attempt++) {
      const parent = await one('getPage', { id: parentId });
      const blocks = parent?.blocks ?? [];
      if (blocks.some(block => block?.type === 'childPage' && block.attrs?.pageId === pageId)) return;
      const at = Number.isSafeInteger(blockAt) ? Math.min(blockAt, blocks.length) : blocks.length;
      try {
        await one('editBlocks', { id: parentId, ifRevision: parent.revision, edits: [{ type: 'insert', at,
          block: { type: 'childPage', attrs: { blockId: randomUUID(), pageId } } }] });
        return;
      } catch (error) {
        if (attempt || !/CONFLICT/.test(error?.code ?? '')) throw error;
      }
    }
  }

  // 添付の中身は bytes（base64）か、この PC のファイルの path。path は画面で開けるファイルと同じ決まり（データ置き場は読まない）で読む
  async function attachmentInput({ path: requested, ...input }, sessionId) {
    if ((requested === undefined) === (input.bytes === undefined)) {
      throw new OpError('INVALID', 'addAttachment: give either bytes (base64) or path (a file on this PC).');
    }
    if (requested === undefined) {
      if (!input.name) throw new OpError('INVALID', 'addAttachment: name is required with bytes.');
      return input;
    }
    if (!fileAccess) throw new OpError('WORKSPACE_UNAVAILABLE', 'addAttachment: this host cannot read files. Send bytes instead.');
    let body;
    let file;
    try {
      const checked = await inspectFile(requested, fileAccess(sessionId));
      file = checked.file;
      if (!checked.stat.isFile()) throw new Error('not a file');
      if (checked.stat.size > ATTACHMENT_FILE_LIMIT) throw new Error('larger than ' + ATTACHMENT_FILE_LIMIT + ' bytes');
      body = await readBounded(file, ATTACHMENT_FILE_LIMIT);
    } catch (error) {
      throw new OpError('INVALID', 'addAttachment: path cannot be read: ' + (error?.message ?? 'unknown error'));
    }
    return { ...input, name: input.name || path.basename(file),
      mediaType: input.mediaType ?? MEDIA_TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
      bytes: body.toString('base64') };
  }

  /**
   * Plus の readPage の Markdown は、画像・データベースのビュー・子ページを「表示できない項目」にし、コードの言語も落とす。
   * 画面と同じ読み方（中継の getPage）で本文を読み、この PC のページと同じ書き方（writeMarkdown）で書き直す。
   * 版（version）とブロックの一覧は Plus の答えのまま。後から読んだ本文が新しくても、その版で書けば Plus が CONFLICT で断る。
   * 読めないとき・この版の知らない種類のブロックがあるときは Plus の Markdown のまま
   */
  async function plusMarkdown(grant, result) {
    try {
      const relay = relayOf(grant);
      const page = await relay.run('getPage', { id: result.pageId });
      const blocks = page?.blocks;
      if (!Array.isArray(blocks) || !blocks.every(function known(block) {
        return isKnownBlock(block?.type) && (block.content ?? []).every(child => child?.type === 'text' || known(child));
      })) return result.markdown;
      const { pages = {}, databases = {}, attachments = {} } = page.references ?? {};
      let listed;
      const titles = new Map();
      const walk = async list => {
        for (const block of list) {
          const id = block.attrs?.pageId ?? block.attrs?.databaseId;
          if (id && !titles.has(id)) {
            const known = pages[id]?.title ?? databases[id]?.title;
            if (known === undefined && !listed) listed = new Map((await relay.run('listPages', {}).catch(() => []))
              .map(item => [item.id, item.title]));
            titles.set(id, known ?? listed.get(id));
          }
          await walk(block.content ?? []);
        }
      };
      await walk(blocks);
      return writeMarkdown(blocks, { titleOf: id => titles.get(id) ?? attachments[id]?.name });
    } catch {
      return result.markdown;
    }
  }

  function relayOf(fixed) {
    const key = JSON.stringify([fixed.uid, fixed.tenantId]);
    if (!relays.has(key)) {
      if (relays.size >= 20) relays.delete(relays.keys().next().value);
      relays.set(key, createPlusWorkspacePages({ session, dataDir, fixed, onWrite: onPlusWrite }));
    }
    return relays.get(key);
  }

  return {
    async list(sessionId) {
      const conversationWorkspace = await conversation(sessionId);
      const status = await session.status({ refresh: false });
      const place = conversationWorkspace === 'personal' ? await personalPlace() : 'plus';
      let items = [];
      let plusUnavailable = false;
      if (!status.signedIn || !status.uid) {
        if (place === 'plus') throw new OpError('WORKSPACE_SIGN_IN_REQUIRED', 'Sign in to use workspace operations.');
      } else {
        try { ({ items } = await list(sessionId)); } catch (error) {
          // Plus may be offline even when the personal location is available.
          if (place === 'plus' || error?.code !== 'WORKSPACE_UNAVAILABLE') throw error;
          plusUnavailable = true;
        }
      }
      items = items.map(item => isPersonalKind(item.kind)
        ? { ...item, writable: place !== 'plus' || item.writable, places: [place] }
        : { ...item, places: ['plus'] });
      if (place !== 'plus' && !items.some(item => isPersonalKind(item.kind))) {
        items.unshift({ ...workspaceItem({ id: 'personal', name: pcUserName() + "'s workspace", kind: 'personal', role: 'owner', own: true }),
          places: [place] });
      }
      const personal = items.find(item => isPersonalKind(item.kind));
      const current = conversationWorkspace === 'personal' ? personal?.id ?? null
        : items.find(item => item.id === conversationWorkspace)?.id ?? null;
      return { items, current, defaultPlace: place, ...(plusUnavailable && { plusUnavailable }) };
    },
    async prepareScreen(sessionId, selectedWorkspace, place, action = {}) {
      const { operation } = action;
      const location = await route(sessionId, selectedWorkspace, place);
      if (location.place === 'plus') return { ...await plusScreen(sessionId, selectedWorkspace), ...location };
      if (PLUS_ONLY_SCREEN.has(operation)) throw new OpError('PLUS_REQUIRED', PLUS_ONLY);
      return { ...location, tenantId: 'personal', uid: null };
    },
    async runScreen(operation, input, grant, { sessionId } = {}) {
      const one = async (name, args) => {
        await checkLocation(grant);
        if (grant.place === 'pc') return withLocal(data => localScreen(data, name, args));
        try { return await (grant.place === 'server' ? grant.server : relayOf(grant)).run(name, args); } catch (error) { throw agentError(error); }
      };
      if (operation === 'addAttachment') return one(operation, await attachmentInput(input, sessionId));
      if (operation === 'createPage') {
        const { blockAt, ...page } = input;
        const created = await one(operation, page);
        if (page.parentId) await placeChildPage(one, page.parentId, created.id, blockAt);
        return withLink(created, grant);
      }
      if (operation === 'createDatabase') {
        const created = await one(operation, input);
        return created?.page ? { ...created, page: withLink(created.page, grant) } : created;
      }
      const result = await readMoved(operation, input, args => one(operation, args), grant.personal ? movedPageIds : null);
      if (operation === 'getPage') return withLink(result, grant);
      return LISTS.has(operation) ? tagged(result, grant.place) : result;
    },
    // A read by an id from before a move. The Plus grant is bound to the id, so each try takes its own
    async read(sessionId, op, input, selectedWorkspace, place) {
      const { personal } = await route(sessionId, selectedWorkspace, place);
      return readMoved(op, input, async args => this.execute(op, args, await this.prepare(sessionId, op, args, selectedWorkspace, place)),
        personal ? movedPageIds : null);
    },
    async prepare(sessionId, op, input, selectedWorkspace, place) {
      const location = await route(sessionId, selectedWorkspace, place);
      if (location.place === 'plus') return { ...await plusPrepare(sessionId, op, input, selectedWorkspace), ...location };
      return { ...location, tenantId: 'personal', uid: null };
    },
    async execute(op, input, grant) {
      await checkLocation(grant);
      let result;
      if (grant.place === 'pc') result = withLocal(data => localAgent(data, { clock })[op](input));
      else if (grant.place === 'server') {
        try { result = await grant.server.run('agent-' + op, input); } catch (error) { throw agentError(error); }
      } else {
        result = await request('/v1/tenants/' + encodeURIComponent(grant.tenantId) + '/workspace-agent/' + op,
          input, grant.uid, { 'x-pleiad-workspace-grant': grant.ticket });
        if (op === 'readPage') return { ...result, markdown: await plusMarkdown(grant, result) };
      }
      return op === 'search' ? { ...result, pages: tagged(result.pages, grant.place) } : result;
    },
  };
}
