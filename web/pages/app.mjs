const root = document.getElementById('content');
const reportPageState = state => {
  if (parent !== window) parent.postMessage({ type:'pleiad:page-state', state }, location.origin);
};
reportPageState('loading');
try {
  const { mountReadOnlyPage } = await import('../generated/assets/file-page.mjs');
  await mountReadOnlyPage(root);
} catch (error) {
  const { t } = await import('../i18n.mjs');
  root.textContent = String(t('pages:errors.read-failed'));
  root.setAttribute('role', 'alert');
  root.setAttribute('aria-busy', 'false');
  reportPageState('failed');
  console.error(error);
}
