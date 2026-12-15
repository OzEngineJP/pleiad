// ==================== 設定 › プラグイン / 会話の右パネル: エージェントのロゴ ====================
// バックエンドの id は直書きせず、エージェントのブランド情報は web/agent-brands.mjs から動的に引く。
import { el } from './dom.mjs';
import { agentBrand } from './agent-brands.mjs';
import { brandLogoUrl, ensureBrandMark } from './brand-marks.mjs';

/** エージェントのロゴ。ロゴの無いエージェントは ◇（web/context-matrix.mjs と同じ規則） */
export function brandMark(id) {
  const brand = agentBrand(id);
  if (brand?.mark) {
    const s = document.createElementNS?.('http://www.w3.org/2000/svg', 'svg') ?? el('span');
    s.setAttribute('class', 'mk');
    s.setAttribute('viewBox', '0 0 24 24');
    s.setAttribute('aria-hidden', 'true');
    s.innerHTML = `<use href="#${ensureBrandMark(brand.logo)}"/>`;
    return s;
  }
  if (brand) {
    const img = el('img', 'mk');
    img.src = brandLogoUrl(brand.logo);
    img.alt = '';
    img.draggable = false;
    return img;
  }
  return el('span', 'mk', '◇');
}
