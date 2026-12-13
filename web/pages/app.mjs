const root = document.getElementById('content');
if (parent !== window) parent.postMessage({ type:'pleiad:page-state', state:'loading' }, location.origin);
try {
  const { mountReadOnlyPage } = await import('../generated/react.mjs');
  await mountReadOnlyPage(root);
} catch (error) {
  const { text, reportPageState } = await import('./bridge.mjs');
  root.textContent = text('errors.read-failed');
  root.setAttribute('role', 'alert');
  root.setAttribute('aria-busy', 'false');
  reportPageState('failed');
  console.error(error);
}
