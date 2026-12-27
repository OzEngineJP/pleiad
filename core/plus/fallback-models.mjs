/** Plus の一覧が読めないときの fallback。管理下のクラウドの自動委譲の既定候補にも使う */
export const PLUS_FALLBACK_MODELS = Object.freeze([
  { id: 'qwen/qwen3.8-27b', name: 'Qwen3.8 27B', reasoning_efforts: ['low', 'medium', 'high'] },
  { id: 'deepseek/deepseek-v4.1-flash-1017', name: 'DeepSeek V4.1 Flash', reasoning_efforts: ['low', 'medium', 'high'] },
  { id: 'z-ai/glm-5.3-flash', name: 'GLM 5.3 Flash', reasoning_efforts: ['low', 'medium', 'high'] },
]);
export const PLUS_FALLBACK_MODEL_IDS = Object.freeze(PLUS_FALLBACK_MODELS.map(row => row.id));
