import type { CSSProperties } from 'react';
import { botFaceSpec as faceSpec } from '../../channels/bot-icon.mjs';

type Spec = { size: number; color: string; viewBox: string; body: string; eye: string; pupil: string };
const botFaceSpec = faceSpec as unknown as (bot: unknown, className?: string, variant?: number | null) => Spec;

/** bot の色の顔。web/channels/bot-icon.mjs の botIcon と同じ DOM（span.bot-face-icon > svg.bot-face-svg）を React で描く */
export function BotFace({ bot, className, variant = null, decorative = false }: { bot: unknown; className?: string; variant?: number | null; decorative?: boolean }) {
  const face = botFaceSpec(bot, className, variant);
  const style = { '--bot-color': face.color, '--face-px': `${face.size}px` } as CSSProperties;
  return <span className={className ? `${className} bot-face-icon` : 'bot-face-icon'} style={style} {...(decorative ? { 'aria-hidden': 'true' } : {})}>
    <svg className="bot-face-svg" viewBox={face.viewBox} aria-hidden="true" focusable="false">
      <path fill="var(--bot-color, #5665CD)" d={face.body} />
      <path fill="var(--bot-eye, #FFFFFF)" d={face.eye} />
      <path fill="var(--bot-pupil, #1C2247)" d={face.pupil} />
    </svg>
  </span>;
}
