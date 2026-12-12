export const browserIconPaths = {
  back: 'm14 5-7 7 7 7', forward: 'm10 5 7 7-7 7', reload: 'M20 10a8 8 0 1 0-1 8M20 4v6h-6',
  close: 'm6 6 12 12M6 18 18 6', plus: 'M12 5v14M5 12h14',
  download: 'M12 4v11M8 12l4 4 4-4M5 19h14', dots: 'M5 12v.01M12 12v.01M19 12v.01',
  file: 'M14 2H6v20h12V6l-4-4v5h5M9 12h6M9 16h6', dir: 'M3 6h7l2 3h9v11H3z',
  viz: 'M4 19V9m8 10V3m8 16v-7M2 21h20',
  web: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM3 12h18M12 3c5 5 5 13 0 18-5-5-5-13 0-18Z',
  tree: 'M4 3v14h6M4 8h6M13 6h7v4h-7zM13 15h7v4h-7z',
  source: 'm8 7-5 5 5 5m8-10 5 5-5 5m-3-13-2 20', preview: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12ZM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z',
  moveWindow: 'M11 20H7a4 4 0 0 1-4-4V8a4 4 0 0 1 4-4h10a4 4 0 0 1 4 4v3M3 9.5h18M14 17h7M18 14l3 3-3 3',
  returnWindow: 'M11 20H7a4 4 0 0 1-4-4V8a4 4 0 0 1 4-4h10a4 4 0 0 1 4 4v3M3 9.5h18M21 17h-7M17 14l-3 3 3 3',
  more: 'M12 4v.01M12 12v.01M12 20v.01', panel: 'M7 4h10a4 4 0 0 1 4 4v8a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4V8a4 4 0 0 1 4-4ZM3 9.5h18M10.5 4v5.5',
  git: 'M6 3v12a4 4 0 0 0 8 0V9M6 8a2 2 0 1 0 0-4 2 2 0 0 0 0 4M14 9a2 2 0 1 0 0-4 2 2 0 0 0 0 4',
  plugins: 'M9 3v4M15 3v4M6 7h12v4a6 6 0 0 1-12 0zM12 17v4',
  profile: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8M4 21a8 8 0 0 1 16 0', chat: 'M4 5h16v11H9l-5 4z', window: 'M3 4h18v16H3zM3 9h18',
  new: 'M12 5v14M5 12h14', attachment: 'm9 12 6-6a3 3 0 0 1 4 4l-9 9a5 5 0 0 1-7-7l9-9',
  saved: 'M12 7v5l3.5 2M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z', external: 'M14 4h6v6M20 4l-9 9M19 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h4',
  chevron: 'm6 9 6 6 6-6',
};
export function tabFavicon(tab) {
  const value = tab.favicon;
  return !tab.page && typeof value === 'string' && /^data:image\/(?:png|jpeg|gif|webp|avif|bmp|svg\+xml|x-icon|vnd.microsoft.icon);base64,/i.test(value) && value.length <= 87520 ? value : null;
}