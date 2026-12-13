// 試験サーバー専用。既存の音声の試験と同じローカルの記録係から正弦波を取る。
export async function generate({ text, generationConfig }, signal, notify, base = process.env.PLEIAD_VOICE_API) {
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(base)) throw new Error('local fixture required');
  notify({ status: 'downloading', percent: 20 });
  notify({ status: 'idle' });
  const response = await fetch(base + '/local-tts', {
    method: 'POST', body: JSON.stringify({ input: text, voice: generationConfig.sid }), signal, redirect: 'error',
  });
  if (!response.ok) throw new Error('fixture failure');
  return { samples: new Float32Array(await response.arrayBuffer()), sampleRate: 44100 };
}
