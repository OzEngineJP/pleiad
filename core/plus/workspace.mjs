import { createHash, randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { inspectFile, readBounded } from '../file-preview.mjs';
import { OpError, stableStringify } from '../ops/registry.mjs';
import { PlusError } from './client.mjs';
import { createPlusWorkspacePages, listWorkspaceTenants, relayErrorOf } from './workspace-pages.mjs';
import { scheduledForDeletion, workspaceItem } from './workspace-operations.mjs';
import { isPersonalKind, ownPersonalTenant } from '../../web/workspace-key.mjs';
import { localAgent, localScreen, PLUS_ONLY_SCREEN } from '../workspace-data/agent.mjs';
import { isKnownBlock } from '../workspace-data/document.mjs';
import { writeMarkdown } from '../workspace-data/markdown.mjs';
import { REUSED } from '../workspace-data/move.mjs';

const TEAM_ONLY = 'This conversation is restricted to its organization.';
const PC_PERSONAL = 'Pages on this PC belong to the personal workspace. Choose it, or leave the workspace out.';
const NO_PC = 'This host keeps no pages on this PC.';
const PLUS_ONLY = 'Comments, sharing, people and storage are on Pleiad Plus only. Move the page to Plus to use them.';
const READ_ONLY = 'This workspace can only be read: its Pleiad Plus contract ended. Move its pages to this PC to keep editing them.';
// The screen operations that list a whole workspace: with no place given, they list both places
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

// The page, database or row an action works on (a new page: the page it goes under)
const targetOf = ({ operation, ...action }) => operation === 'createPage' || operation === 'createDatabase'
  ? action.parentId ?? undefined : action.pageId ?? action.databaseId ?? action.id ?? undefined;
const tagged = (items, place) => Array.isArray(items) ? items.map(item => ({ ...item, place })) : items;

function pcUserName() {
  try { return os.userInfo().username || 'PC'; } catch { return 'PC'; }
}

/**
 * The AI's workspace operations. A personal conversation reaches the pages kept on this PC (local, the place 'pc') and the
 * personal workspace on Plus ('plus'); a team conversation reaches its organization on Plus only.
 *
 * local        — () => an open store (openWorkspaceStore), closed after each call; leave it out where the host keeps no pages
 * moves        — the page moves of this host (core/plus/page-moves.mjs), for workspace.movePages
 * defaultPlace — async () => 'pc' | 'plus' | undefined: where a Plus member's new top-level pages go (Plus when unset)
 * onPlusWrite  — (operation, input) => called before each operation goes to Plus (the host pins the notetaker voice files
 *                whose refs it carries: core/voice/notes-voices.mjs). Throwing stops the write
 * fileAccess   — sessionId => the host's file access policy (core/file-preview.mjs inspectFile), for addAttachment's path
 */
export function createWorkspaceOperations({ session, dataDir, workspaceOf, local, moves, defaultPlace, onPlusWrite, fileAccess, clock = () => new Date() }) {
  const relays = new Map();
  const pcGrant = { place: 'pc', tenantId: 'personal', uid: null };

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
  // Whether a page, database or row with this ID (or a deletion that can be undone) is kept on this PC
  function onThisPc({ target, deletion }) {
    if (!local || (!target && !deletion)) return false;
    return withLocal(data => {
      if (deletion) return data.transfer.inTrash(deletion);
      try { data.transfer.page(target); return true; } catch (error) {
        if (error?.code === 'NOT_FOUND' || error?.code === 'INVALID') return false;
        throw error;
      }
    });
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

  /**
   * The personal workspace on Plus, when this account has one to use: a Plus member's, or one whose contract ended and
   * that can still be read until Plus removes it (tenant null when signed out or without Plus). unreachable: Plus could
   * not be asked, so a page that is not on this PC may still be there.
   */
  async function plusPersonal() {
    const status = await session.status({ refresh: false });
    if (!status.signedIn || !status.uid) return { tenant: null };
    let tenants;
    try { tenants = await listWorkspaceTenants(session.client, status.uid); } catch (error) {
      if (agentError(error)?.code === 'WORKSPACE_UNAVAILABLE') return { tenant: null, unreachable: true };
      throw agentError(error);
    }
    const tenant = ownPersonalTenant(tenants);
    const usable = tenant && (!status.account || status.account.status === 'plus' || scheduledForDeletion(tenant));
    return { tenant: usable ? tenant : null };
  }

  /**
   * Where one call goes: 'pc', 'plus', or 'both' (a read that lists both places).
   * An ID kept on this PC goes to this PC; a new page with no parent goes to the default place; the rest goes to Plus
   * when there is a personal workspace there, else to this PC.
   */
  async function route(sessionId, selectedWorkspace, place, { target, deletion, merge = false, create = false } = {}) {
    const conversationWorkspace = await conversation(sessionId, selectedWorkspace);
    if (conversationWorkspace !== 'personal') {
      if (place === 'pc') throw new OpError('WORKSPACE_FORBIDDEN', TEAM_ONLY);
      return 'plus';
    }
    // A workspace picked by its Plus ID is the personal one when it is this account's personal workspace
    let personal;
    const found = async () => (personal ??= await plusPersonal());
    const isPersonal = async () => !selectedWorkspace || selectedWorkspace === 'personal' || (await found()).tenant?.id === selectedWorkspace;
    if (place === 'pc') {
      if (!local) throw new OpError('WORKSPACE_UNAVAILABLE', NO_PC);
      if (!await isPersonal()) throw new OpError('WORKSPACE_FORBIDDEN', PC_PERSONAL);
      return 'pc';
    }
    if (place === 'plus' || !local) return 'plus';
    if (onThisPc({ target, deletion })) return 'pc';
    if (!await isPersonal()) return 'plus';
    const { tenant, unreachable } = await found();
    // Offline, what is not on this PC may be on Plus: a list shows this PC alone, the rest says Plus cannot be reached
    // (place 'pc' writes here anyway)
    if (!tenant) return !unreachable ? 'pc' : merge ? 'both' : 'plus';
    if (merge) return 'both';
    if (create) return (await defaultPlace?.()) === 'pc' ? 'pc' : 'plus';
    return 'plus';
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

  // A read of both places goes on with this PC alone while Plus cannot be reached
  async function orThisPc(place, prepare) {
    if (place !== 'both') return { ...await prepare(), place };
    try { return { ...await prepare(), place }; } catch (error) {
      if (error?.code !== 'WORKSPACE_UNAVAILABLE') throw error;
      return { ...pcGrant, plusUnavailable: true };
    }
  }

  // 作ったページ・読んだページを画面で開くリンク（Plus はワークスペースも添える。画面の住所と同じ形）
  function withLink(page, grant) {
    if (!page?.id) return page;
    const hash = '#pleiad/pages/' + page.id;
    return { ...page, link: grant.place === 'pc' ? hash : '?workspace=' + encodeURIComponent(grant.tenantId) + hash };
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
      let items = [];
      let plusUnavailable = false;
      if (!status.signedIn || !status.uid) {
        if (!local || conversationWorkspace !== 'personal') throw new OpError('WORKSPACE_SIGN_IN_REQUIRED', 'Sign in to use workspace operations.');
      } else {
        try { ({ items } = await list(sessionId)); } catch (error) {
          // Offline, the pages kept on this PC are still there
          if (!local || conversationWorkspace !== 'personal' || error?.code !== 'WORKSPACE_UNAVAILABLE') throw error;
          plusUnavailable = true;
        }
      }
      const tenant = items.find(item => isPersonalKind(item.kind));
      const onPlus = Boolean(tenant) && (!status.account || status.account.status === 'plus' || Boolean(tenant.deleteAt));
      items = items.map(item => !isPersonalKind(item.kind) ? { ...item, places: ['plus'] }
        : { ...item, writable: local ? true : item.writable, places: [...(local ? ['pc'] : []), ...(onPlus ? ['plus'] : [])] })
        .filter(item => item.places.length);
      if (conversationWorkspace === 'personal' && local && !items.some(item => isPersonalKind(item.kind))) {
        items.unshift({ ...workspaceItem({ id: 'personal', name: pcUserName() + "'s workspace", kind: 'personal', role: 'owner', own: true }),
          places: ['pc'] });
      }
      const personal = items.find(item => isPersonalKind(item.kind));
      const current = conversationWorkspace === 'personal' ? personal?.id ?? null
        : items.find(item => item.id === conversationWorkspace)?.id ?? null;
      const place = conversationWorkspace !== 'personal' || !local ? 'plus'
        : !onPlus ? 'pc' : (await defaultPlace?.()) === 'pc' ? 'pc' : 'plus';
      return { items, current, defaultPlace: place, ...(plusUnavailable && { plusUnavailable }) };
    },
    async prepareScreen(sessionId, selectedWorkspace, place, action = {}) {
      const { operation } = action;
      const where = await route(sessionId, selectedWorkspace, place, {
        target: targetOf(action), deletion: operation === 'restorePage' ? action.deletionId : undefined,
        merge: LISTS.has(operation), create: (operation === 'createPage' || operation === 'createDatabase') && !action.parentId,
      });
      if (where === 'pc') {
        if (PLUS_ONLY_SCREEN.has(operation)) throw new OpError('PLUS_REQUIRED', PLUS_ONLY);
        return pcGrant;
      }
      return orThisPc(where, () => plusScreen(sessionId, selectedWorkspace));
    },
    async runScreen(operation, input, grant, { sessionId } = {}) {
      const one = async (name, args) => {
        if (grant.place === 'pc') return withLocal(data => localScreen(data, name, args));
        try { return await relayOf(grant).run(name, args); } catch (error) { throw agentError(error); }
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
      if (operation === 'getPage') return withLink(await one(operation, input), grant);
      const result = await one(operation, input);
      if (!LISTS.has(operation)) return result;
      if (grant.place !== 'both') return tagged(result, grant.place === 'pc' ? 'pc' : 'plus');
      return [...tagged(withLocal(data => localScreen(data, operation, input)), 'pc'), ...tagged(result, 'plus')];
    },
    async prepare(sessionId, op, input, selectedWorkspace, place) {
      const where = await route(sessionId, selectedWorkspace, place, { target: input.pageId ?? input.databaseId, merge: op === 'search' });
      if (where === 'pc') return pcGrant;
      return orThisPc(where, () => plusPrepare(sessionId, op, input, selectedWorkspace));
    },
    async execute(op, input, grant) {
      const onPc = () => withLocal(data => localAgent(data, { clock })[op](input));
      if (grant.place === 'pc') {
        if (op !== 'search') return onPc();
        const { pages, more } = onPc();
        return { pages: tagged(pages, 'pc'), more, ...(grant.plusUnavailable && { plusUnavailable: true }) };
      }
      const result = await request('/v1/tenants/' + encodeURIComponent(grant.tenantId) + '/workspace-agent/' + op,
        input, grant.uid, { 'x-pleiad-workspace-grant': grant.ticket });
      if (op === 'readPage') return { ...result, markdown: await plusMarkdown(grant, result) };
      if (op !== 'search') return result;
      if (grant.place !== 'both') return { ...result, pages: tagged(result.pages, 'plus') };
      const pc = onPc();
      const limit = input.limit ?? 25;
      const pages = [...tagged(pc.pages, 'pc'), ...tagged(result.pages, 'plus')];
      return { pages: pages.slice(0, limit), more: pc.more || result.more || pages.length > limit };
    },
    /** For workspace.movePages: a move belongs to a personal conversation */
    async prepareMove(sessionId, selectedWorkspace) {
      if (!moves) throw new OpError('WORKSPACE_UNAVAILABLE', NO_PC);
      if (await conversation(sessionId, selectedWorkspace) !== 'personal') throw new OpError('WORKSPACE_FORBIDDEN', TEAM_ONLY);
      const { signedIn, uid } = await session.status({ refresh: false });
      if (!signedIn || !uid) throw new OpError('WORKSPACE_SIGN_IN_REQUIRED', 'Sign in to move pages between this PC and Pleiad Plus.');
      if (selectedWorkspace && selectedWorkspace !== 'personal' && (await plusPersonal()).tenant?.id !== selectedWorkspace) {
        throw new OpError('WORKSPACE_FORBIDDEN', PC_PERSONAL);
      }
      return { uid };
    },
    async planMove(input) {
      try { return await moves.plan(input); } catch (error) { throw agentError(error); }
    },
    async move(input) {
      try { return await moves.move(input); } catch (error) { throw agentError(error); }
    },
  };
}
