const paths = {
  page: 'M4 4h10l6 6v10H4zM14 4v6h6',
  right: 'm9 6 6 6-6 6', down: 'm6 9 6 6 6-6', back: 'm14 6-6 6 6 6',
  plus: 'M12 5v14M5 12h14', close: 'm6 6 12 12M18 6 6 18',
  search: 'M16 16l4 4M18 11a7 7 0 1 1-14 0 7 7 0 0 1 14 0Z',
  comment: 'M20 11a8 8 0 0 1-8 8H5l1.3-3.2A8 8 0 1 1 20 11z',
  menu: 'M4 7h16M4 12h16M4 17h16', more: 'M5 12h1m5 0h1m5 0h1',
  grip: 'M9 5h.01M15 5h.01M9 12h.01M15 12h.01M9 19h.01M15 19h.01',
  table: 'M3 5h18v14H3zM3 10h18M3 15h18M10 5v14',
  text: 'M4 6h16M4 11h16M4 16h10', heading: 'M6 5v14m12-14v14M6 12h12',
  list: 'M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01',
  check: 'M4 4h16v16H4zM8 12l3 3 5-6', quote: 'M4 7h7v5l-4 5M14 7h6v5l-4 5',
  rule: 'M4 12h16', code: 'm8 6-6 6 6 6m8-12 6 6-6 6M14 5l-4 14',
  upload: 'M12 16V4m-4 4 4-4 4 4M4 15v5h16v-5',
  lock: 'M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3',
  link: 'M10 14l4-4M8 16l-1 1a3 3 0 0 1-4-4l4-4a3 3 0 0 1 4 0m2 6a3 3 0 0 0 4 0l4-4a3 3 0 0 0-4-4l-1 1',
  trash: 'M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12M10 11v5M14 11v5',
  send: 'm3 4 18 8-18 8 4-8zm4 8h14', expand: 'M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7',
  monitor: 'M3 5h18v11H3zM9 20h6M12 16v4',
  phone: 'M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1 1 .4 1.9.7 2.8a2 2 0 0 1-.5 2.1L8 9.9a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.8.7a2 2 0 0 1 1.7 2z',
  cloud: 'M7 18h10a4 4 0 0 0 .6-7.96A5.5 5.5 0 0 0 7.2 9.2 4.4 4.4 0 0 0 7 18z',
  mic: 'M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM6 11a6 6 0 0 0 12 0M12 17v4M9 21h6', stop: 'M7 7h10v10H7z',
  people:'M9 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM3 19a6 6 0 0 1 12 0M16 5.5a3 3 0 0 1 0 5.5M18 14a5 5 0 0 1 3 5',
  restore: 'M4 5v5h5M4.6 10A8 8 0 1 1 5 14',
  up: 'm6 15 6-6 6 6', copy: 'M9 9h11v11H9zM5 15V5h10',
  pen: 'M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4', arrowDown: 'M12 5v14m-6-6 6 6 6-6',
} as const;

export function Icon({ name }: { name: keyof typeof paths }) {
  return <svg className="wp-icon" viewBox="0 0 24 24" aria-hidden="true" fill="none"
    stroke="currentColor" strokeWidth={name === 'grip' ? 2.5 : 1.5} strokeLinecap="round" strokeLinejoin="round">
    <path d={paths[name]} />
  </svg>;
}
