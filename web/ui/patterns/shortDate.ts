import { fmt } from '../../i18n.mjs';

const FAR = 300 * 24 * 60 * 60 * 1000;

/** 行の中に出す短い日付（12/2）。10 か月より離れた日は、どの年か分かるよう年も付ける */
export function shortDate(when: string, now = Date.now()): string {
  return fmt.dateTime(when, { ...(Math.abs(new Date(when).getTime() - now) > FAR && { year: 'numeric' as const }), month: 'numeric', day: 'numeric' });
}
