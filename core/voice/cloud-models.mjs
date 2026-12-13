// Plus のイメージ作成とホスト起動で共有する。ハッシュの検査はイメージ作成時に行う。
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { STT_MODEL } from './stt-model.mjs';
import { modelFilesPresent } from './model-download.mjs';

export const CLOUD_MODEL_DIR = '/opt/pleiad-voice-models';
export const CLOUD_MODELS = [STT_MODEL];
export const CLOUD_VOICE_VERSION = STT_MODEL.id;
export const CLOUD_VOICE_MARKER = 'chat-voice.enabled';

export function cloudVoiceReady(dir = CLOUD_MODEL_DIR, resolve = createRequire(import.meta.url).resolve) {
  try {
    if (fs.readFileSync(path.join(dir, CLOUD_VOICE_MARKER), 'utf8').trim() !== CLOUD_VOICE_VERSION) return false;
    resolve('sherpa-onnx-node');
    resolve('sherpa-onnx-linux-x64/sherpa-onnx.node');
    return CLOUD_MODELS.every(model => modelFilesPresent(path.join(dir, model.dirName), model.files));
  } catch {
    return false;
  }
}
