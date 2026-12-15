import { createBotEnablement, createHostBotEnablements } from '../../web/bot-enablement.mjs';
import { hostOrOwn, ownHostIdOrNull } from '../../web/host-ref.mjs';

// 確認ダイアログでは「使う」を選ぶ。どのホストの設定を読み書きするかは画面と本物の切り替えに任せる。
export function botConsent() {
  const enabled = new Set<string>();
  const invoke = async (host: string, op: string, args: any) => {
    if (op === 'settings.set' && args.key === 'botEnabled' && args.value) enabled.add(host);
    return { value: enabled.has(host) };
  };
  const create = (call: Parameters<typeof createBotEnablement>[0]) => {
    const setting = createBotEnablement(call);
    return { ...setting, request: async () => {
      if (await setting.read()) return 'on';
      await setting.write(true);
      return 'enabled';
    } };
  };
  const botEnablement = create((op: string, args: object) => invoke(hostOrOwn(), op, args));
  return { enabled, botEnablement, botEnablementOn: createHostBotEnablements(botEnablement, invoke, { create, ownHostId: ownHostIdOrNull }) };
}
