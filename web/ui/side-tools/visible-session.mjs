export function visiblePanelSession(state, channelsUi) {
  if (channelsUi?.tab !== 'channels') return state.current ?? null;
  return channelsUi.panelSession?.() ?? null;
}
