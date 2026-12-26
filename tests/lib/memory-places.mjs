// 記憶の試験用の正本。記憶は bot の子なので、bot を先に置いておく（無い bot の記憶は書けない）。
import { testPlaces } from './test-places.mjs';
import { PC } from '../../core/place/index.mjs';

const BOT = { name: 'owl', icon: '', color: null, persona: '', run: { backend: 'fake', model: '', effort: '', mode: '' }, usualHostId: null, sendToOthers: false, pulse: {}, memory: {}, createdAt: 1, updatedAt: 1 };

/** @param {string[]} bots 置いておく bot の id。options は testPlaces と同じ（key の既定は、この PC の置き場） */
export async function memoryPlaces(bots, options = {}) {
  const places = await testPlaces({ key: PC, ...options });
  for (const id of bots) if (!places.of(null).get('bot', id)) await places.put('bot', id, BOT);
  return places;
}
