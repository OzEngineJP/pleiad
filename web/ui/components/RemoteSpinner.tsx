export function RemoteSpinner() {
  return <svg className="rm-spin" viewBox="0 0 16 16" aria-hidden="true">
    <circle className="rm-spin-track" cx="8" cy="8" r="6" />
    <path className="rm-spin-arc" d="M8 2a6 6 0 0 1 6 6" />
  </svg>;
}
