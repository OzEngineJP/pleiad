// 部品に渡す host の束を、決めたホストへ向けた物にする。
// setupChannels の host は「今見ている面のホスト」へ向く。流れはホストの違うスレッドを並べるので、投稿・入力欄ごとに向き先が違う。
/**
 * @param {object} host setupChannels の host
 * @param {() => string | null} hostId 向き先（自分のホストは null）。呼んだ時に読む
 */
export function hostAt(host, hostId) {
  const at = Object.create(host);
  if (typeof host.forHost === 'function') {
    const { invokeOn: _invokeOn, forHost: _forHost, scheduleEnvironment: _scheduleEnvironment, ...routed } = host.forHost(hostId);
    Object.assign(at, routed);
  }
  const viewed = () => hostId() === (host.viewHostId?.() ?? null);
  return Object.assign(at, {
    viewHostId: hostId,
    ...(host.scheduleEnvironment ? { scheduleEnvironment: zone => host.scheduleEnvironment(zone, hostId()) } : {}),
    invoke: (op, args, options) => (viewed() ? host.invoke(op, args, options) : host.invokeOn(hostId(), op, args, {}, options)),
    ...(host.activityForHost ? { activityForHost: (id = hostId()) => host.activityForHost(id) } : {}),
    ...(host.openThread ? { openThread: (channelId, threadId, opts) => (viewed() ? host.openThread(channelId, threadId, ...(opts ? [opts] : [])) : host.openThread(channelId, threadId, { hostId: hostId(), ...opts })) } : {}),
    ...(host.openImage ? { openImage: (src, caption, path, origin) => host.openImage(src, caption, path, origin, hostId()) } : {}),
    ...(host.ensureListRows ? { ensureListRows: (ids) => (hostId() ? Promise.resolve(false) : host.ensureListRows(ids)) } : {}),
  });
}
