// プレビューの OS の窓の入口。画面（タブの帯・iframe・メニュー）は React（web/ui/preview-window/）が描く。
// ここは、HTML に置いた <pleiad-preview-window> を取り付け先として React の束へ渡すだけ。
class PreviewWindowHost extends HTMLElement {
  connectedCallback() {
    void import('./generated/preview-window.mjs').then(({ mountPreviewWindow }) => mountPreviewWindow(this));
  }
}
customElements.define('pleiad-preview-window', PreviewWindowHost);
