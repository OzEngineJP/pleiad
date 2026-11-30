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

export function mountBrowserControlBadge(element, initial) {
  const pause = document.createElement('span'); pause.className = 'b2-pause';
  const label = document.createElement('span');
  const grow = document.createElement('span'); grow.className = 'b2-grow';
  const button = document.createElement('button'); button.className = 'b2-action';
  element.append(pause, label, grow, button);
  function update(props) {
    label.textContent = props.label;
    button.textContent = props.action;
    button.classList.toggle('nudge', props.nudged);
    button.disabled = props.busy;
    button.onclick = props.onPress;
  }
  update(initial);
  return { update, dispose() {} };
}

export function createFileTreePresentation() {
  return rows => {
    for (const { row, props } of rows) {
      const name = document.createElement('span');
      name.className = 'nm';
      name.textContent = props.name;
      row.append(name);
    }
  };
}
