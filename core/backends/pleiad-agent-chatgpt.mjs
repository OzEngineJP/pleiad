export const chatGptEndpoint = id => typeof id === 'string' && /^chatgpt-[0-9a-f]{32}$/.test(id);
