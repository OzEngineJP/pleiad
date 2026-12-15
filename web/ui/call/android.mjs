import { remoteBridge } from '../../shell-bridge.mjs';
import { Action, CALL_VERSION, NotificationAction, outputs } from '../../../core/call/contract.mjs';

// Bind once the authenticated host connection and the call controller are ready.
// The shell retains a cold-start tap until takeCall consumes it.
export function bindAndroidCalls({ host = window, hostConnection, dispatch, onError = () => {} }) {
  const remote = remoteBridge(host);
  if (!remote?.notify?.takeCall) return () => {};
  let disposed = false;
  async function respond() {
    const parsed = NotificationAction.safeParse(await remote.notify.takeCall());
    if (disposed || !parsed.success || parsed.data.hostId !== remote.hostId) return;
    const { hostId, ringId, action } = parsed.data;
    const pending = outputs['call.pending'].parse(await hostConnection(hostId).request('call.pending', { version: CALL_VERSION }));
    if (disposed || !pending.rings.some(r => r.ringId === ringId && r.expiresAt > pending.serverNow)) return;
    return dispatch(Action.parse({ requestId: crypto.randomUUID(), action, value: { hostId, ringId } }));
  }
  const receive = () => respond().catch(onError);
  host.addEventListener('plyremote:call', receive);
  void receive();
  return () => {
    disposed = true;
    host.removeEventListener('plyremote:call', receive);
  };
}
