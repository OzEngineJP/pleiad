// The Node protocol tests drive the tab controller without mounting React.
export function createBrowserTabPresentation() {
  return {
    render(entries) {
      for (const { el, props } of entries) {
        const pick = document.createElement('button');
        pick.className = 'bu-tab-pick';
        pick.textContent = props.name;
        pick.setAttribute('aria-selected', String(props.selected));
        pick.onclick = props.onPick;
        props.pickRef(pick);
        el.replaceChildren(pick);
      }
    },
    dispose() {},
  };
}
