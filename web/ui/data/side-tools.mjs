/** Host operations used by the conversation panels. The caller supplies the
 * current connection and records successful control changes for this device.
 * @param {{ request: (command: string, args?: Record<string, any>, options?: { timeoutMs?: number; bulk?: boolean }) => Promise<any>, deviceOperating?: Set<string> }} options
 */
export function createSideToolOperations({ request, deviceOperating }) {
  const call = (command) => (args) => request(command, args);
  const invoke = (op) => (args) => request('invoke', { op, args });
  const files = {
    resolve: call('resolvePath'),
    open: (command, args) => request(command, args),
  };
  const browser = {
    openPage: call('pageOpen'),
    reportReturn: invoke('app.reportSlow'),
    watchPage: call('pageWatch'),
    resolvePage: call('pageResolve'),
    pageResult: call('pageResult'),
    resolvePath: files.resolve,
    watchSession: call('watchSession'),
    navigate: call('chromeNavigate'),
    pinWindow: call('chromePinWindow'),
    address: call('chromeAddress'),
    status: call('chromeStatus'),
    environment: call('pageEnv'),
    cancelDownload: invoke('browser.cancelDownload'),
    listProfiles: invoke('browser.listProfiles'),
    useProfile: invoke('browser.useProfile'),
    startScreencast: call('browserScreencast'),
    stopScreencast: call('browserScreencastStop'),
    acknowledgeScreencast: call('browserScreencastAck'),
    inputScreencast: call('browserScreencastInput'),
    async takeOver(args) {
      const result = await request('chromeTakeOver', args);
      if (args.by === 'device') deviceOperating?.add(args.sessionId);
      return result;
    },
    async resume(args) {
      const result = await request('chromeResume', args);
      deviceOperating?.delete(args.sessionId);
      return result;
    },
  };
  return {
    browser, files,
    git: (command, args) => request(command, args, { timeoutMs: 30_000 }),
    // hostId: ほかのホストの記録の印は、束を配るそのホストに作らせる
    visualizationToken: async (origins, hostId = null) => (await request('vizOnce', { origins, ...(hostId ? { hostId } : {}) }))?.token ?? null,
    context: {
      load: call('sessionContext'),
      backends: call('backends'),
      nativeInstructions: call('nativeInstructions'),
      findings: call('contextFindings'),
      settings: call('contextSettings'),
      scopes: call('contextScopes'),
      saveSetting: call('setContextSettings'),
      agentMcp: call('agentMcp'),
      hooks: call('sessionHooks'),
      diff: call('contextDiff'),
      refresh: call('refreshContext'),
      setMcp: call('setSessionMcp'),
      startMcpAuth: call('mcpAuthStart'),
      // The shared hooks settings sheet still uses the legacy request contract.
      hookRequest: (command, args) => request(command, args),
    },
    // 残す・退避・捨てるは、一覧を読んだ会話（sessionId）を宛先に付ける。ルーターがその会話のホストへ送る
    // （worktree の id は短いので、別のホストに同じ id があっても手元を消さない。サーバーは知らない sessionId を捨てる）。
    // 下書きの分けは、会話が無いので下書きのホスト（hostId）を宛先にする
    worktrees: {
      ask: (hostId, sessionId, messageId, prompt) => request('sendMessage', { hostId, sessionId, messageId, prompt }),
      unask: (hostId, sessionId, messageId) => request('messageAction', { hostId, sessionId, messageId, action: 'cancel' }),
      split: ({ sessionId, cwd, hostId }) => request('worktreeSplit', {
        ...(sessionId ? { sessionId } : {}), cwd, ...(!sessionId && hostId ? { hostId } : {}),
      }),
      keep: (id, kept, sessionId) => request('worktreeKeep', { id, kept, ...(sessionId ? { sessionId } : {}) }),
      archive: (row, sessionId) => request('worktreeArchive', { id: row.id, ...(sessionId ? { sessionId } : {}) }),
      discard: (row, sessionId) => request('worktreeDiscard', { id: row.id, ...(sessionId ? { sessionId } : {}) }),
      restore: (sessionId, ref) => request('worktreeRestore', { ...(sessionId ? { sessionId } : {}), ref }),
    },
  };
}

/** Dispatch requests after the browser layer has verified their source and origin. */
export function createPageRequestHandler({
  operations, currentSession, currentRevision = () => 0, hostOfSession = () => null, fileMenu, prepareFileMenu, openVisualization, useFile, useText, jump, worktrees, mermaid,
}) {
  const sent = new Map();
  const hostOf = id => { try { return hostOfSession(id) ?? null; } catch { return null; } };
  /** hostId: 窓で開いた別ホストのページの頼みに main が付ける、そのページのホスト（desktop/preview-windows.cjs） */
  return async (request, { sessionId, hostId = null, menu, menuError } = {}) => {
    if (!request || typeof sessionId !== 'string' || !sessionId) return false;
    // 会話の印だけで手元の会話として扱わない。ページのホストと、この画面が知っている会話のホストが違えば断る
    if (hostId && hostOf(sessionId) !== hostId) throw new Error('unavailable');
    const revision = currentRevision();
    const here = () => currentSession() === sessionId && currentRevision() === revision;
    const path = typeof request.path === 'string' && request.path ? request.path : null;
    switch (request.type) {
      case 'file-menu':
        if ((!path && !request.viz?.hash) || !Number.isFinite(request.x) || !Number.isFinite(request.y)) return false;
        if (request.prepareOnly === true) {
          prepareFileMenu?.({
            path, sessionId, kind: request.kind === 'directory' ? 'directory' : 'file', prepare: request.prepare,
            ...(typeof request.base === 'string' ? { base: request.base } : {}),
          });
          return true;
        }
        await fileMenu(request.x, request.y, {
          ...(menu ? { windowMenu: menu, menuError } : {}),
          path, sessionId, kind: request.kind === 'directory' ? 'directory' : 'file',
          ...(request.viz ? { viz: request.viz } : {}), missing: request.missing === true,
          ...(typeof request.prepare === 'string' ? { prepare: request.prepare } : {}),
          ...(typeof request.base === 'string' ? { base: request.base } : {}),
        });
        return true;
      case 'open-viz':
        if (!request.viz?.hash) return false;
        return (await openVisualization({
          sessionId, path: path ?? '', missing: request.missing === true,
          hash: request.viz.hash, entry: request.viz.entry, title: request.viz.title,
        })) !== false;
      case 'use-file': {
        if (!here() || !path) return false;
        const where = await operations.files.resolve({ path, sessionId });
        if (!here() || !where?.path) return false;
        return useFile({ path: where.path, name: where.path.split(/[\\/]/).at(-1), mime: '' }, sessionId);
      }
      case 'use-text':
        if (!here() || typeof request.text !== 'string') return false;
        useText(request.text, sessionId);
        return true;
      case 'jump':
        return here() && jump(request.event ?? {}, sessionId);
      case 'mermaid':
        // ページの CSP では Mermaid を走らせられないので、ホストの隔離した iframe で描いて SVG を返す
        if (typeof request.source !== 'string' || !mermaid) throw new Error('unavailable');
        return mermaid(request.source);
      case 'worktree': {
        const { action, id, kept, row, ask, ref } = request;
        // 残す・退避・捨てるは、頼んだページの会話のホストへ（ほかのホストの会話の頼みで手元の同じ id を触らない）
        if (action === 'keep' && typeof id === 'string') { await worktrees.keep(id, kept === true, sessionId); return true; }
        if (action === 'ask' && typeof row?.id === 'string') {
          // ページから届く依頼先や依頼文の材料は使わず、ページの会話で読んだ一覧から選ぶ。
          const hostId = hostOf(sessionId);
          if (!hostId) return false;
          const result = await operations.git('gitWorktrees', { sessionId, hostId });
          const source = result?.worktrees?.rows?.find(w => w.leftover?.id === row.id)?.leftover;
          if (!source?.mergeSessionId) return false;
          const receipt = await worktrees.ask(source, hostId);
          if (receipt) sent.set(receipt.messageId, { sessionId, receipt });
          return receipt;
        }
        if (action === 'unask' && ask?.messageId) {
          const saved = sent.get(ask.messageId);
          if (saved?.sessionId !== sessionId) return false;
          sent.delete(ask.messageId);
          return worktrees.unask(saved.receipt);
        }
        if (action === 'archive' && typeof row?.id === 'string') return worktrees.archive(row, sessionId);
        if (action === 'discard' && typeof row?.id === 'string') return worktrees.discard(row, sessionId);
        if (action === 'restore' && row && (ref == null || typeof ref === 'string')) return worktrees.restore(row, ref, sessionId);
        throw new Error('unavailable');
      }
      default:
        return false;
    }
  };
}

/** Reserve the returned directory for the conversation that started the split. */
export async function startConversationWorktree({
  split, sessionId, cwd, hostId = null, draft, currentSession, currentDraft, reserve, applyDirectory, setError, refresh,
}) {
  const visible = () => currentSession() === sessionId && (sessionId || currentDraft() === draft);
  try {
    // hostId: 下書きの作業場所のホスト（会話が無いときだけ使う。会話があれば会話のホストへ送る）
    const result = await split({ sessionId, cwd, ...(hostId ? { hostId } : {}) });
    const target = sessionId ?? draft.sessionId;
    if (target) await reserve({ cwd: result.cwd, worktreePending: false }, target);
    else {
      draft.cwd = result.cwd;
      if (visible()) await applyDirectory(result.cwd);
    }
    if (visible() || target && currentSession() === target) setError(null);
    return true;
  } catch (error) {
    if (visible()) setError(error);
    return false;
  } finally {
    void Promise.resolve().then(refresh).catch(() => {});
  }
}
