// The same tool row moves between its original history position and the final activity node.
import { el } from "./dom.mjs";
import { reducedMotion, switchTiming } from "./motion.mjs";
import { setShownOnChange } from "./ui/shown-state.mjs";
import { clearToolStatus } from "./tool-bundle.mjs";

const move = (node, mutate, motion = true) => {
  const before = motion && node.isConnected ? node.getBoundingClientRect() : null;
  const focus = node.contains(document.activeElement) ? document.activeElement : null;
  mutate();
  focus?.focus({ preventScroll: true });
  if (!before || reducedMotion() || !node.isConnected) return;
  const after = node.getBoundingClientRect();
  node.animate([
    { transform: `translate(${before.left - after.left}px, ${before.top - after.top}px)`, opacity: .65 },
    { transform: "none", opacity: 1 },
  ], switchTiming("dur"));
};

export class RunningTools {
  constructor(changed, { before, after, project }) {
    this.changed = changed;
    this.before = before;
    this.after = after;
    this.cards = new Set();
    this.el = el("div", "running-tools");
    this.rows = el("div", "running-tool-rows");
    this.el.append(this.rows);
    this.project = project;
    this.toggle = () => {
      const stick = this.before?.();
      this.expanded = !this.expanded;
      this.layout();
      this.after?.(stick);
    };
  }
  get size() { return this.cards.size; }
  /** Restore completed rows without animating each historical start and finish. */
  batch(fn) {
    this.restoring = (this.restoring ?? 0) + 1;
    try { return fn(); }
    finally {
      if (!--this.restoring) { this.layout(); this.changed(); this.after?.(false); }
    }
  }
  add(card) {
    if (this.cards.has(card)) return;
    const stick = this.before?.();
    card.resumeToolRow = () => this.add(card);
    card.restoreToolRow = () => this.remove(card);
    card.toolHome = el("span", "tool-home");
    card.before(card.toolHome);
    this.cards.add(card);
    card.classList.add("tc-at-end");
    card.paintRunningHeading?.(true);
    move(card, () => this.rows.append(card), !this.restoring);
    card.toolBundle?.paint();
    this.layout();
    if (!this.restoring) { this.changed(); this.after?.(stick); }
  }
  remove(card) {
    if (!this.cards.delete(card)) return;
    const stick = this.before?.();
    const focused = card.contains(document.activeElement);
    const open = card.querySelector(".tc-details")?.open;
    move(card, () => {
      card.toolHome.replaceWith(card);
      card.toolHome = null;
      card.classList.remove("tc-at-end");
      setShownOnChange(card, true, { kind: "fast" });
      card.paintRunningHeading?.(false);
      card.toolBundle?.paint();
      if (open || focused) card.toolBundle?.reveal(card);
    }, !this.restoring);
    if (!this.size) this.expanded = false;
    this.layout();
    if (!this.restoring) { this.changed(); this.after?.(stick); }
  }
  layout() {
    if (this.restoring) return;
    [...this.cards].forEach((card, i) => { setShownOnChange(card, this.expanded || i < 3, { kind: "fast" }); });
    if (!this.paintControls && this.size) this.paintControls = this.project(this.el);
    this.paintControls?.({
      overflow: Math.max(0, this.size - 3), expanded: Boolean(this.expanded), onToggle: this.toggle,
      status: [...this.cards].map(card => `${card.toolLabel ?? ""} ${card.toolSubject ?? ""}`).join("; "),
    });
  }
  clear() {
    for (const card of [...this.cards]) {
      this.remove(card);
      card.classList.remove("tc-running");
      clearToolStatus(card);
      card.toolBundle?.paint();
    }
  }
}
