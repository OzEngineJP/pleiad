import { t, has } from './i18n.mjs';
import { createTabStrip, browserIcon } from './tab-strip.mjs';
import { createPanelWindows, holdPreviewSession } from './panel-windows.mjs';
import { createChromeWindowRelay } from './chrome-window-relay.mjs';
import { reportReturn } from './return-timing.mjs';
import { desktopBridge, remoteBridge } from './shell-bridge.mjs';
import { createCombo } from './combo.mjs';
import { runMark } from './arc.mjs';
import { createAddressBar, hasFileViews } from './address-bar.mjs';
import { createControlBadge, createTabHolderStore } from './chrome-control.mjs';
import { createDownloadsUi } from './chrome-downloads.mjs';
import { pageRequestOf, framePoint } from './page-frame.mjs';
import { samePath } from './file-actions.mjs';
import { createPageTabs } from './page-tabs.mjs';
import { createHostPageChannels, createHostPages, loadPageFrame } from './host-page-frame.mjs';
import { createBrowserTree } from './browser-tree.mjs';
import { openExternalLink } from './link-open.mjs';
import { browserShortcutLabel } from './header-entries.mjs';
import { hide } from './motion.mjs';
import { setShownOnChange } from './ui/shown-state.mjs';

/** メニューの行のアイコン（タブの列・アドレスバーと同じ線の絵） */
const menuIcon = kind => { const svg = browserIcon(kind); svg.classList.add('i'); return svg; };
/** 待ちを見せ始めるまで（これより短い待ちは何も出さない）と、失敗とみなす上限（ms）。 */
const LOAD_DELAY = 150, LOAD_LIMIT = 60000;
const htmlFile = path => /\.html?$/i.test(path ?? '');
/** サーバーが返した元の HTML の鍵の URL（印の出どころ f<印>.localhost の /f/<鍵>/…）だけを通す */
const isolatedHtmlUrl = raw => {
  try {
    const url = new URL(raw);
    return url.protocol === 'http:' && !url.username && !url.password && /^[a-z0-9][a-z0-9-]{0,61}\.localhost$/.test(url.hostname)
      && /^\/f\/[A-Za-z0-9_-]{40,8192}\//.test(url.pathname) ? url.href : null;
  } catch { return null; }
};

// Right-pane browser styles; injected once when the host reports browserUnify (always, since stage C1).
const css = `
.bu-display{flex:none;font-size:12px!important;padding:6px 8px!important;border-radius:var(--r-pill);min-height:34px}
.bu-display:hover{background:var(--surface-3)}
.bu-page-update-bar{margin-left:var(--bu-tree-width);display:flex;align-items:center;gap:12px;padding:4px 12px;font-size:12px}.bu-page-update-bar[hidden]{display:none}.bu-page-update{display:block;margin:0 0 0 auto;padding:6px 12px!important;color:var(--ink-blue)!important}
.bu-page-host[hidden],.bu-local-page[hidden],.bu-explorer[hidden],.bu-explorer-list[hidden],.bu-explorer-failed[hidden]{display:none!important}
.bu-local-page{width:100%;height:100%;border:0;display:block;background:var(--surface-paper)}
.bu-panel{position:relative;--bu-tree-width:0px}
.browser-unify .bu-panel>.cp-screen{margin-left:var(--bu-tree-width);width:calc(100% - var(--bu-tree-width))}
.bu-explorer{position:absolute;top:0;bottom:0;left:0;z-index:6;display:flex;flex-direction:column;background:var(--surface-paper);color:var(--ink);font-size:13px}
.bu-explorer-head{display:flex;align-items:center;justify-content:space-between;min-height:38px;padding:0 12px}.bu-explorer-head>span{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.bu-explorer-list{flex:1;min-height:0;overflow:auto;padding:0 6px}.file-preview-content[hidden]{display:none!important}.bu-explorer-list .tree-row{min-height:30px;padding-top:0;padding-bottom:0}.bu-explorer-list .tree-row.sel{background:var(--surface-2);box-shadow:none}.bu-explorer{border-right:1px solid var(--line)}.bu-explorer-head button{border:0;background:none;color:inherit;cursor:pointer;width:28px;height:28px;padding:5px}.bu-explorer-head svg{width:16px;height:16px}.bu-tree-more{border:0;background:none;color:inherit;padding:5px;cursor:pointer}
.bu-explorer-list .tree-row>svg{width:16px;height:16px;flex:none}.bu-tree-more{width:28px;height:28px;margin-left:auto;opacity:0}.tree-row:hover .bu-tree-more,.tree-row.sel .bu-tree-more{opacity:1}
.bu-explorer-failed{flex:1;min-height:0;overflow:auto;display:flex;flex-direction:column;align-items:flex-start;gap:8px;padding:6px 12px}.bu-explorer-failed>p{margin:0;color:var(--ink-strong);font-weight:600;overflow-wrap:anywhere}.bu-explorer-head button:disabled{opacity:.35;cursor:default}
.bu-tree-resize{position:absolute;right:-3px;top:0;bottom:0;width:6px;cursor:col-resize;touch-action:none}.bu-tree-resize:focus-visible{outline:var(--ring-width) solid var(--line-focus);outline-offset:var(--ring-inset)}
.bu-tree-overlay{box-shadow:6px 0 18px var(--shadow)}
@media(max-width:600px){.bu-display{font-size:11px!important;min-height:44px;padding:4px!important}.bu-tree-more{opacity:1;min-width:44px;min-height:44px}.bu-explorer-list .tree-row{min-height:44px}.bu-explorer-failed .btn{min-height:44px;padding:0 16px}}

.bu-chrome{--bu-frame:var(--surface-3);--bu-bar:var(--surface-1);--bu-omni:var(--surface-2);color:var(--ink);flex:none;min-width:0;position:relative}
[data-theme=dark] .bu-chrome{--bu-frame:var(--surface-0);--bu-bar:var(--surface-3);--bu-omni:var(--surface-paper)}
.bu-chrome button{font:inherit;color:inherit;cursor:pointer;border:0;background:none}
.bu-chrome [hidden]{display:none!important}
.bu-chrome button:focus-visible,.bu-crumbs:focus-visible{outline:var(--ring-width) solid var(--line-focus);outline-offset:var(--ring-inset)}
.bu-icon{display:inline-flex;align-items:center;justify-content:center;flex:none;width:34px;height:34px;border-radius:50%;padding:0}
.bu-icon:hover:not(:disabled),.bu-crumb:hover,.bu-count:hover{background:var(--surface-3)}
.bu-icon svg{width:18px;height:18px;flex:none}.bu-icon:disabled{opacity:.35;cursor:default}
@property --fade-s{syntax:'<number>';inherits:false;initial-value:1}
@property --fade-e{syntax:'<number>';inherits:false;initial-value:1}
/* Tabs shrink to 96px, then scroll sideways with faded edges (24px). */
.bu-tabs{display:flex;align-items:end;height:42px;padding:4px 0 0;overflow-x:auto;overflow-y:hidden;scrollbar-width:none;flex:0 1 auto;min-width:0;--fade-s:1;--fade-e:1;-webkit-mask-image:linear-gradient(to right,rgba(0,0,0,var(--fade-s)) 0,#000 24px,#000 calc(100% - 24px),rgba(0,0,0,var(--fade-e)) 100%);mask-image:linear-gradient(to right,rgba(0,0,0,var(--fade-s)) 0,#000 24px,#000 calc(100% - 24px),rgba(0,0,0,var(--fade-e)) 100%);transition:--fade-s var(--dur-fast) linear,--fade-e var(--dur-fast) linear}
.bu-tabs.fade-s{--fade-s:0}.bu-tabs.fade-e{--fade-e:0}.bu-tabs::-webkit-scrollbar{display:none}
.bu-tab{height:38px;padding:0 6px 4px 12px;display:flex;align-items:center;flex:0 1 240px;width:240px;max-width:240px;min-width:96px;border-radius:10px 10px 0 0;position:relative;overflow:hidden;color:var(--ink-weak);transition:background-color var(--dur-fast) var(--ease-out)}
.bu-tab+.bu-tab:before{content:'';position:absolute;left:0;top:9px;height:20px;width:1px;background:var(--line)}
.bu-tab.on{background:var(--bu-bar);color:var(--ink)}.bu-tab.on:before,.bu-tab.on+.bu-tab:before{display:none}
.bu-tab:not(.on):hover{background:color-mix(in srgb,var(--bu-bar) 55%,transparent)}
.bu-tab-pick:focus-visible{outline:none!important}.bu-tab:has(>.bu-tab-pick:focus-visible){box-shadow:inset 0 0 0 2px var(--line-focus)}
.bu-tab-pick{display:flex;align-items:center;gap:8px;min-width:0;flex:1;height:100%;padding:0;text-align:left}
.bu-tab-title{overflow:hidden;white-space:nowrap;flex:1;font-size:12px;mask-image:linear-gradient(to right,#000 calc(100% - 18px),transparent)}
.bu-favicon{width:16px;height:16px;flex:none}.bu-loading{animation:bu-pulse var(--dur-pulse) ease-in-out infinite alternate}@keyframes bu-pulse{to{opacity:.3}}
@media(prefers-reduced-motion:reduce){.bu-loading{animation:none;opacity:.55}}
/* Tab close: a 16px glyph in a 22px circle, 6px from the right edge. Hover 14% / press 22% of the text colour. */
.bu-tab-close{width:22px;height:22px;margin-left:2px;flex:none;display:inline-flex;align-items:center;justify-content:center;border-radius:50%;padding:0}
.bu-tab-close svg{width:16px;height:16px}
.bu-tab-close:hover{color:var(--ink-strong);background-image:linear-gradient(color-mix(in srgb,currentColor 14%,transparent),color-mix(in srgb,currentColor 14%,transparent))}
.bu-tab-close:active{color:var(--ink-strong);background-image:linear-gradient(color-mix(in srgb,currentColor 22%,transparent),color-mix(in srgb,currentColor 22%,transparent))}
/* Under 120px per tab, inactive tabs show their close only on hover; the active tab keeps 120px. */
.bu-narrow .bu-tab:not(.on) .bu-tab-close{position:absolute;right:6px;top:6px;margin:0;opacity:0;background-color:color-mix(in srgb,var(--bu-bar) 55%,var(--bu-frame));transition:opacity var(--dur-fast) linear}
.bu-narrow .bu-tab:not(.on):hover .bu-tab-close,.bu-narrow .bu-tab:not(.on):focus-within .bu-tab-close{opacity:1}
.bu-narrow .bu-tab.on{min-width:120px}
.bu-spacer{flex:none;height:1px}
.bu-new{width:36px;height:34px;align-self:center}.bu-tabrow-gap{flex:1 0 8px}.bu-panel-close{margin-right:4px}
.bu-list svg{width:16px;height:16px}.bu-list[aria-expanded=true]{background:var(--surface-3)}
/* All tabs (opened from the chevron). */
.bu-alltabs{position:absolute;z-index:31;width:300px;max-width:calc(100% - 16px);display:flex;flex-direction:column;padding:6px;border-radius:12px;background:var(--surface-paper);box-shadow:0 0 0 1px var(--line),0 8px 24px var(--shadow);transform-origin:top right}
.bu-alltabs-q{flex:none;height:32px;border:0;border-radius:8px;background:var(--surface-1);color:var(--ink);font:inherit;font-size:13px;padding:0 10px;margin-bottom:4px;outline:none}
.bu-alltabs-q:focus-visible{outline:var(--ring-width) solid var(--line-focus);outline-offset:var(--ring-inset)}
.bu-alltabs ul{list-style:none;margin:0;padding:0;overflow:auto;min-height:0}
.bu-alltabs li{display:flex;align-items:center;gap:8px;height:30px;padding:0 8px;border-radius:8px;font-size:12.5px;white-space:nowrap;cursor:pointer}
.bu-alltabs li:hover{background:var(--surface-1)}.bu-alltabs li.act{background:var(--surface-2)}
.bu-alltabs li .t{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis}
.bu-alltabs li[aria-current=true] .t{font-weight:700;color:var(--ink-blue)}.bu-alltabs li .bu-favicon{color:var(--ink-weak)}
.bu-alltabs li.none{color:var(--ink-weak);cursor:default}.bu-alltabs li.none:hover{background:none}
.bu-toolbar{position:relative;display:flex;align-items:center;gap:2px;height:46px;padding:0 6px;background:var(--bu-bar);min-width:0}
.bu-omni{position:relative;display:flex;align-items:center;flex:1;min-width:0;gap:8px;height:34px;border-radius:17px;margin:0 4px;padding:0 4px 0 12px;background:var(--bu-omni);cursor:var(--text-cursor,text)}
.bu-omni.bu-file{padding-left:4px;gap:4px}.bu-tree{width:28px;height:26px;border-radius:13px}.bu-tree svg{width:17px;height:17px}
.bu-crumbs{flex:1;min-width:0;height:100%;display:flex;align-items:center;overflow:hidden;white-space:nowrap;font-size:13.5px;cursor:var(--text-cursor,text)}
.bu-crumb{flex:none;min-width:0;padding:3px 5px;border-radius:6px;line-height:18px}.bu-current{flex:0 1 auto;overflow:hidden;text-overflow:ellipsis;font-weight:600;cursor:var(--text-cursor,text)!important}
.bu-crumb:first-child{color:var(--ink-weak)}.bu-separator{flex:none;width:14px;margin:0 -1px;color:var(--ink-weak);text-align:center;opacity:.7}.bu-ellipsis{flex:none}
.bu-measure .bu-crumb{flex:none}.bu-views{display:inline-flex;flex:none;padding:2px;border-radius:999px;background:var(--surface-3)}
.bu-views .bu-icon{width:auto;height:24px;padding:0 10px;gap:4px;font-size:12px;border-radius:999px}.bu-views svg{display:none;width:15px;height:15px}
.bu-views .on{background:var(--surface-paper);box-shadow:0 1px 2px var(--shadow)}.bu-views.bu-icons svg{display:block}.bu-views.bu-icons span{display:none}.bu-views.bu-icons .bu-icon{padding:0 7px}
.bu-saved{display:inline-flex;align-items:center;gap:5px;flex:none;height:22px;padding:0 9px;border-radius:11px;background:var(--surface-3);color:var(--ink-weak);font-size:12px}
.bu-saved svg{width:13px;height:13px}.bu-saved-title{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600}
.bu-external{width:28px;height:26px;border-radius:13px;flex:none;margin-left:2px}.bu-external svg{width:16px;height:16px}
.bu-address-input{width:100%;min-width:0;flex:1;border:0;outline:0;background:none;color:var(--ink);font:inherit;font-size:13px;padding:0 8px;height:100%}
.bu-editing .bu-omni,.bu-omni:has(:focus-visible){box-shadow:none;outline:var(--ring-width) solid var(--line-focus);outline-offset:var(--ring-inset)}
.bu-editing .bu-omni{background:var(--surface-paper)}.bu-toolbar:not(.bu-editing) .bu-address-input,.bu-editing .bu-tree,.bu-editing .bu-external{position:absolute;pointer-events:none}.bu-toolbar:not(.bu-editing) .bu-address-input{left:0;top:0}
/* One ring only: no outlines inside the pill. Kept after .bu-chrome button:focus-visible (same specificity (0,2,1)). */
.bu-omni button:focus-visible,.bu-omni input:focus-visible,.bu-crumbs:focus-visible{outline:none}
.bu-suggestions,.bu-address-error{position:absolute;z-index:20;top:43px;left:8px;right:8px;background:var(--surface-paper);border-radius:var(--r-m);box-shadow:0 4px 16px var(--shadow);padding:6px}
.bu-suggestion{display:block;width:100%;text-align:left;padding:8px 12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;border-radius:var(--r-s)}.bu-suggestion:hover,.bu-suggestion[aria-selected=true]{background:var(--surface-2)}
.bu-address-error{color:var(--ink-danger);font-size:13px;padding:10px 14px}.bu-conversation{display:none}.bu-toolbar .bu-count{display:none}
.tabn-badge{position:relative;display:grid;place-items:center;width:20px;height:20px;flex:none;padding:0;border:0;background:transparent;font-size:12px;line-height:16px;color:var(--ink-weak)}
.tabn-badge>svg{position:absolute;inset:0;width:20px;height:20px;overflow:visible}.tabn-badge>svg rect{stroke:currentColor}.tabn-value{position:relative;z-index:1}
.bu-tight>.bu-forward:disabled{display:none}
.bu-mobile>.bu-icon:not(.bu-conversation):not(.bu-more){display:none}.bu-mobile .bu-conversation{display:inline-flex}.bu-mobile .bu-count{display:grid;margin:0 12px}.bu-mobile .bu-count.tabn-badge{color:var(--ink-weak);position:relative}.bu-mobile .bu-count.tabn-badge::before{content:'';position:absolute;inset:-12px}.bu-phone-filename{font-weight:600}
.bu-mobile .bu-omni{height:34px;margin:0 2px}.bu-mobile .bu-crumbs{font-size:13px;text-overflow:ellipsis;display:block;line-height:34px}
.bu-overview{display:flex;flex-direction:column;background:var(--surface-0);max-height:70dvh;overflow:visible}
.bu-ov-head{display:flex;align-items:center;gap:2px;flex:none;height:52px;padding:0 4px;background:var(--surface-3)}
.bu-ov-head .bu-icon{width:44px;height:44px}
.bu-ov-head .bu-conv{flex:1;min-width:0;max-width:none;margin:0 4px}
.bu-ov-head .bu-conv input{height:44px;font-size:14px;padding:0 28px 0 12px}
.bu-ov-head .bu-conv::after{top:18px;right:12px}
.bu-ov-head .bu-conv>.run{top:15px}
.bu-ov-head .bu-conv .clist{width:268px;max-width:calc(100vw - 70px)}
.bu-ov-cards{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;padding:16px;overflow-y:auto;flex:1;min-height:0;align-content:start}
.bu-card{position:relative;min-width:0;overflow:hidden;border-radius:var(--r-m);background:var(--surface-paper)}.bu-card.on{outline:var(--ring-width) solid var(--line-focus);outline-offset:var(--ring-inset)}
.bu-card-pick{width:100%;text-align:left;padding:0 10px 10px!important}.bu-card-preview{display:block;width:100%;aspect-ratio:4/3;object-fit:cover;margin-bottom:8px}.bu-card-label{display:flex;gap:6px;align-items:center;padding-right:16px}.bu-card-title{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px}.bu-card-close{position:absolute;right:4px;bottom:4px;width:24px;height:24px}
.browser-unify #filePreview[data-panel=chrome-window]{padding:0;gap:0;overflow:hidden}
.browser-unify #filePreview[data-panel=chrome-window]>.file-preview-head,.browser-unify #filePreview[data-panel=chrome-window]>.file-preview-toolbar{display:none}
.browser-unify #filePreview[data-panel=chrome-window] .file-preview-body-layout{padding:0;gap:0}
.browser-unify #filePreview[data-panel=chrome-window] .file-preview-content{padding:0;overflow:hidden;display:flex;flex-direction:column}
.browser-unify .cp.bu-panel{display:flex;flex-direction:column;flex:1;min-height:0;gap:0;padding:0}
.browser-unify .bu-panel>.cp-screen{flex:1;min-height:0;border:0;border-radius:0;margin:0 0 0 var(--bu-tree-width)}
.bu-tab.bu-flash{animation:bu-flash var(--dur-flash) ease-out}@keyframes bu-flash{0%,40%{background:color-mix(in srgb,var(--line-blue) 22%,transparent)}}
@media(prefers-reduced-motion:reduce){.bu-tab.bu-flash{animation:none;outline:var(--ring-width) solid var(--line-focus);outline-offset:var(--ring-inset)}}
.bu-agent{display:grid;place-items:center;flex:none;width:14px;height:14px}
.bu-agent .run svg{width:12.32px;height:12.32px;stroke-width:1.7}
/* Keep the conversation picker, new tab, all tabs and panel close outside the scrolling tabs. */
.bu-tabrow{display:flex;align-items:center;height:42px;min-width:0;gap:4px;padding-left:8px;background:var(--bu-frame)}
.bu-tabrow .bu-conv{flex:none;align-self:flex-start;min-width:0;max-width:220px;margin-top:4px}
.bu-conv input{height:34px;font-size:13px;padding:0 24px 0 12px}
.bu-conv::after{content:'';position:absolute;right:10px;top:12px;width:6px;height:6px;border-right:1.5px solid currentColor;border-bottom:1.5px solid currentColor;transform:rotate(45deg);color:var(--ink-weak);pointer-events:none}
.bu-conv>.run{position:absolute;left:8px;top:10px;display:grid;place-items:center;pointer-events:none}
.bu-conv>.run svg{width:14px;height:14px}
.bu-conv:has(>.run:not([hidden])) input{padding-left:28px}
.bu-conv .clist{z-index:30}
.bu-tabrow .bu-tabs{align-self:stretch}
/* 2px loading line under the address bar (PC and phone): shown once a wait passes 150 ms, until the tab supplies its content or fails. */
.bu-load{position:absolute;left:0;right:20%;bottom:0;height:2px;background:var(--line-blue);animation:bu-load var(--dur-pulse) ease-in-out infinite alternate}
@keyframes bu-load{to{right:0}}
@media(prefers-reduced-motion:reduce){.bu-load{animation:none}}
/* First load of an isolated HTML / visualization page: one plane over the frame (their content is not ours to draw). */
.bu-page-sk{position:absolute;inset:0;z-index:2;pointer-events:none;background:var(--surface-paper);animation:bu-sk-in var(--dur) var(--ease-out) both}
.bu-page-sk .history-line{height:100%;border-radius:0;background:linear-gradient(90deg,var(--surface-1) 40%,var(--surface-3) 50%,var(--surface-1) 60%) 0 0/300% 100% no-repeat}
[data-theme=dark] .bu-page-sk .history-line{background:linear-gradient(90deg,var(--surface-3) 40%,var(--surface-0) 50%,var(--surface-3) 60%) 0 0/300% 100% no-repeat}
.bu-page-sk[hidden]{display:none}
.bu-page-failed{position:absolute;inset:0;z-index:2;display:grid;place-items:center;padding:24px;background:var(--surface-paper);color:var(--ink-weak);font-size:13px;text-align:center}.bu-page-failed[hidden]{display:none}
@keyframes bu-sk-in{from{opacity:0}}
@media(prefers-reduced-motion:reduce){.bu-page-sk,.bu-page-sk .history-line{animation:none}}
.cp-screen>.bu-page-host{position:absolute;inset:0;width:100%;height:100%;border:0;display:block;z-index:5;background:var(--surface-paper)}
/* Downloads of the conversation's Chrome window: the button left of the menu, the list (popover on desktop, sheet on phone). */
.dl-btn,.bu-more{position:relative}.dl-btn.on{background:var(--surface-3)}
.dl-ring{position:absolute;inset:0;width:100%!important;height:100%!important;transform:rotate(-90deg);pointer-events:none}
.dl-ring circle{fill:none;stroke-width:2}.dl-ring .tr{stroke:var(--line)}
.dl-ring .pg{stroke:var(--ink-blue);stroke-linecap:round;transition:stroke-dashoffset var(--dur) linear}
.dl-dot{position:absolute;right:5px;top:5px;width:7px;height:7px;border-radius:50%;background:var(--ink-blue);pointer-events:none}
.dl-pop{position:absolute;z-index:31;right:8px;width:320px;max-width:calc(100% - 16px);max-height:280px;overflow:auto;padding:6px;border-radius:12px;background:var(--surface-paper);box-shadow:0 0 0 1px var(--line),0 8px 24px var(--shadow)}
.dl-row{position:relative;display:flex;align-items:center;gap:2px;border-radius:8px;min-height:48px;padding-right:4px}
.dl-row.is-run{padding-bottom:6px}.dl-row:hover{background:var(--surface-hover)}
.dl-main{flex:1;min-width:0;display:flex;align-items:center;gap:10px;padding:6px 4px 6px 8px;border-radius:8px;color:var(--ink)!important;text-align:left}
.dl-main:disabled{cursor:default}
.dl-main>svg{width:18px;height:18px;flex:none;color:var(--ink-weak)}
.dl-tx{min-width:0;display:flex;flex-direction:column;line-height:1.45}
.dl-name{font-size:12.5px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.dl-sub{font-size:11px;color:var(--ink-weak);overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.dl-row.bad .dl-sub{color:var(--ink-danger)}
.dl-row .bu-icon{width:30px;height:30px;color:var(--ink-weak)}.dl-row .bu-icon svg{width:14px;height:14px}
.dl-bar{position:absolute;left:36px;right:40px;bottom:4px;height:2px;border-radius:1px;background:var(--line);overflow:hidden}
.dl-bar i{display:block;height:100%;background:var(--ink-blue);transition:width var(--dur) linear}
@media (prefers-reduced-motion:reduce){.dl-bar i,.dl-ring .pg{transition:none}}
.dl-sheet{position:absolute;left:0;right:0;top:0;bottom:0;z-index:40;background:var(--surface-paper);color:var(--ink);display:flex;flex-direction:column}
.dl-sheet-head{display:flex;align-items:center;height:52px;padding:0 4px 0 16px;font-weight:600;font-size:17px;flex:none}.dl-sheet-head span{flex:1}
.dl-sheet-head .bu-icon{width:44px;height:44px}
.dl-sheet-list{flex:1;min-height:0;overflow:auto;padding:0 8px 16px}
.dl-sheet .dl-row{min-height:60px}.dl-sheet .dl-main{gap:12px;padding:8px 4px 8px 8px}.dl-sheet .dl-main>svg{width:22px;height:22px}
.dl-sheet .dl-name{font-size:15px}.dl-sheet .dl-sub{font-size:12.5px}
.dl-sheet .dl-row .bu-icon{width:44px;height:44px}.dl-sheet .dl-row .bu-icon svg{width:18px;height:18px}
.dl-sheet .dl-bar{left:42px;right:50px;bottom:5px}
@media(max-width:760px){.browser-unify #filePreview{padding:0;border-radius:0}.browser-unify #filePreview .file-preview-content{border-radius:0}}
/* Phone: the tab list covers the whole panel, so the chrome row must not be its containing block (it is only 48px tall). */
@media(max-width:600px){.bu-tabrow{display:none}.bu-toolbar{height:48px}.bu-chrome{position:static}.bu-overview{position:absolute;inset:0;max-height:none;z-index:40}}
`;

// i18n-dynamic: tabs:address.locations.
/** アドレスバーと一覧の題。Pleiad のページはホスト名でなく、ファイル・フォルダーの名前かページの名前。Web は空（ホスト名を出す） */
export function pageName(tab) {
  const page = tab?.page; if (!page?.kind) return '';
  if ((['file', 'dir', 'html'].includes(page.kind) || page.kind === 'viz') && page.path) return String(page.path ?? '').replace(/[\\/]+$/, '').split(/[\\/]/).at(-1) || page.path || '';
  if (page.kind === 'viz') return tab.title ?? '';
  if (page.kind === 'html') return page.title || tab.title || '';
  return t(`tabs:address.locations.${page.kind}`, { defaultValue:tab.title || '' });
}

/** タブの帯と一覧の題。Pleiad のページはページの <title>（「· Pleiad」付き）でなく、ファイル・フォルダーの名前かページの名前。新しいタブのページは「新しいタブ」 */
export function tabLabel(tab) {
  if (tab?.page?.kind === 'new') return t('tabs:strip.new');
  return pageName(tab) || tab?.title || tab?.page?.path || tab?.url || t('tabs:strip.new');
}

/**
 * 右の欄（タブの列・アドレスバー・ファイルツリー・スマホの入口）。web/client.mjs は本体が browserUnify を返したときに読む（常に返す）。
 * deps:
 *   - operations・state・chrome（web/chrome-panel.mjs）・showMenu・notify
 *   - preview: web/file-preview.mjs（タブの ⋮ と右クリックのファイルの操作 tabMenu）。osActions(会話): その会話のサーバーのある PC の画面か（外で開く操作を出す）
 *   - controlStore: web/chrome-control.mjs の chromeControlStore（エージェントが動いているか・止めたか）
 *   - holderStore: web/chrome-control.mjs の createTabHolderStore（タブの持ち手。頭の行の印と同じ置き場を頭の行と分け合う。無ければ自分で持つ）
 *   - onPageRequest(request, { sessionId, targetId }): ファイルのページからの頼み（tab:page-request）。worktree の頼みは戻り値・例外をページへ返す
 *   - onTabsChange(): タブの列を描き直したとき（頭の行の [N] が数を追う）
 *   - windows: web/chrome-panel.mjs の createWindowTable（上の列の番号・エージェントのいる窓・固定）。無ければ上の列は出ない
 *   - conversations(): browser.chromeWindows の行（この会話と窓のある直接の子。上の列の題のチップ）
 *   - waiting(id): その会話にブラウザーの依頼が来ている（題のチップの印の色の点・入口の「依頼待ちなら Chrome のタブ」）
 *   - deviceOperating(id): この端末が「端末で操作」で引き継いでいる（自分が操作している間は切り替えられる）
 */
export function createBrowserUnify(deps = {}) {
  const { operations, state = {}, chrome = () => null, showMenu = () => {}, notify = () => {}, osActions = () => false } = deps;
  const currentSession = deps.currentSession ?? (() => state.current);
  const workingDirectory = deps.workingDirectory ?? (() => state.cwd ?? '');
  const lifetime = new AbortController();
  const unsubscribers = [];
  const pendingReissue = new Set();
  const listen = (unsubscribe) => { if (typeof unsubscribe === 'function') unsubscribers.push(unsubscribe); };
  let style;
  // 待ちを見せ始めるまでと失敗とみなす上限（ms）。試験が短い値へ替えられる
  const loadDelay = deps.loadDelay ?? LOAD_DELAY, loadLimit = deps.loadLimit ?? LOAD_LIMIT;
  // 上の列（会話の題・ウィンドウの番号）の元: chromeWindow イベントの表と、窓のある子の会話の一覧（browser.chromeWindows の行）
  const windowsTbl = deps.windows ?? null;
  const convIds = () => new Set([currentSession(), ...(deps.conversations?.() ?? []).map(row => row?.sessionId).filter(Boolean)]);
  // active は端末内のページ、または切り替えの応答待ちの選択だけ。確定した映像の対象は chrome().tabId が持つ。
  // 選んだタブは会話ごとに持つ（会話を行き来しても、戻った会話の選択を残す）
  // タブの持ち手は会話ごとの置き場（holderStore。頭の行の印と同じものを見る）
  const pagesFor = deps.pagesFor ?? (() => true);
  const rows = new Map(), holderStore = deps.holderStore ?? createTabHolderStore(); let enabled = false, pagePort = null, isolatedPort = null, order = 0;
  const activeTabs = new Map(), recentSessions = new Map();
  const orders = new Map();
  const PANEL_SESSIONS = 8;   // 右パネルをメモリに持つ直近の会話の数
  const session = () => chrome()?.sessionId ?? currentSession();
  const activeOf = id => activeTabs.get(id) ?? null;
  const forgetSession = id => {
    for (const tab of pages.list(id)) pages.close(tab);
    rows.delete(id); activeTabs.delete(id); recentSessions.delete(id);
    for (const [targetId, entry] of frames) if (entry.sessionId === id) dropFrame(targetId);
    for (const key of [...orders.keys()]) if (key.startsWith(`${id}:`)) orders.delete(key);
  };
  const touchSession = id => {
    if (!id) return;
    recentSessions.delete(id); recentSessions.set(id, true);
    while (recentSessions.size > PANEL_SESSIONS) forgetSession(recentSessions.keys().next().value);
  };
  /** 欄が別の会話を映していれば、その会話に向けて開く（chrome-panel の open の target。閉じていれば開き、開いていれば映す会話だけ替える）。向いたら true */
  const aim = sessionId => { if (sessionId && sessionId !== session()) chrome()?.open?.(null, { target:sessionId }); return sessionId === session(); };
  const pageOpen = input => operations.openPage({ ...input, theme:pageEnv?.theme });
  // 別ホストの会話のページの行き先と、コメント類の橋渡し（web/host-page-frame.mjs）
  const otherHostOf = id => deps.otherHostOf?.(id) ?? null;
  const hostPages = deps.hostPages ?? createHostPages({ hostOf:otherHostOf, bridge:null });
  const hostChannels = deps.hostChannels ?? createHostPageChannels({ hostOf:otherHostOf });
  const pages = createPageTabs({ pageOpen, originOf:hostPages.origin, changed:() => { if (enabled) paint(); },
    // ページを出している間の会話を windows の枠へ宣言する。ホストが分からない会話を手元とみなして宣言しない
    holdSession:id => {
      const host = deps.otherHostOf ? deps.otherHostOf(id) : null;
      return host === undefined ? null : holdPreviewSession(id, host);
    },
    // 今開いている会話は main など既存の枠で既に通る。宣言の返事の 1 往復で開くのを遅くしない
    holdWait:id => id !== currentSession(),
    // 「触った」はページが送る活動だけでなく、映像側の持ち手も数える（Chrome の映像のタブを人が操作中なら、戻ったときの上書きも「触った」）
    touched:tab => holderOf(tab.sessionId, tab.chromeId ?? tab.targetId).holder === 'human',
    release:tab => { if (['file', 'dir', 'html'].includes(tab.page?.kind) && tab.page.path) operations.watchPage({ sessionId:tab.sessionId, path:tab.page.path, kind:tab.page.kind === 'dir' ? 'dir' : 'file', tab:tab.targetId }).catch(() => {}); },
    onError:error => failed(error) });
  // AI のブラウザーの映像を OS の窓のタブへ移した会話（web/chrome-window-relay.mjs。PC 版だけ）。移した間は映像のタブを列に出さない（移動。複製ではない）
  // 端末内のページを Chrome で映していたタブは、移した間はページの表示に戻す（vacate）
  let relay = null;
  const hostOf = deps.otherHostOf ?? (() => null);
  const relayOf = id => {
    const host = hostOf(id);
    return host === undefined ? null : relay?.forHost(host);
  };
  const heldInWindow = id => relayOf(id)?.holds(id);
  const allTabs = id => { const local = pages.list(id), linked = new Set(local.map(tab => tab.chromeId).filter(Boolean)); const merged = [...local, ...(heldInWindow(id) ? [] : (rows.get(id) ?? []).filter(tab => !linked.has(tab.targetId)))];
    for (const tab of merged) { const key = `${id}:${tab.targetId}`; if (!orders.has(key)) orders.set(key, ++order); }
    return merged.sort((a,b) => orders.get(`${id}:${a.targetId}`) - orders.get(`${id}:${b.targetId}`)); };
  // タブの列は選んだ会話の窓全部のタブ（承認済み 2026-11-08。窓番号は出さない）。子を選んだら子の分だけ
  const tabs = () => allTabs(session());
  const current = () => { const chosen = activeOf(session()); return tabs().find(tab => tab.targetId === chosen?.targetId) ?? tabs().find(tab => tab.targetId === chrome()?.tabId) ?? tabs()[0] ?? null; };
  const holderOf = (sessionId, targetId) => holderStore.holderOf(sessionId, targetId);
  const phoneQuery = matchMedia('(max-width: 600px)');
  const phone = () => phoneQuery.matches;
  // サーバーが 'view-only' で断った（引き継ぐ前の AI のタブ）は、文を出さずに行を AI の形に描き直して [引き継ぐ] を促す
  const failed = error => (error?.code ?? error?.message) === 'view-only' ? refusedViewOnly() : notify(t(`tabs:address.reasons.${error?.code ?? error?.message}`, { defaultValue:t('tabs:address.failed') }));
  /** サーバーが 'view-only' で断った: 画面の持ち手が古かった（AI へ戻った後に押した など）。そのタブの持ち手を AI に戻して描き直し、[引き継ぐ] を促す */
  function refusedViewOnly(targetId = chrome()?.screencastState?.agentTabId ?? null) {
    const sessionId = session();
    if (sessionId && targetId) holderStore.event({ type:'tab:holder', sessionId, targetId, holder:'ai' });
    paint(); badge?.nudge();
  }
  // 引き継ぐ前の AI のタブ（映像は見るだけ）か。そのタブへは戻る・進む・再読み込み・閉じる・表示の切り替えを送らない
  const viewOnlyTab = (sessionId, id) => id != null && id === chrome()?.screencastState?.agentTabId && holderOf(sessionId, id).holder !== 'human';
  /**
   * 今あるタブへの chromeNavigate。サーバーが 'view-only' で断った（画面の持ち手が古かった）ら、文を出さずに AI の形へ描き直して促し、blocked を返す。
   * アドレスバー・タブの列・メニューのどの入口から来ても同じにする（アドレスバーは自分で失敗の文を出すので、ここで受ける）
   */
  const chromeNavigate = args => operations.navigate(args).catch(error => {
    if ((error?.code ?? error?.message) !== 'view-only') throw error;
    refusedViewOnly(args.targetId ?? undefined); return { blocked:true };
  });
  /** 送らずに [引き継ぐ] を促す。AI のタブを映していなければ映してから（[引き継ぐ] の行は AI のタブを映している間だけ出る）。blocked で呼び手に知らせる */
  async function nudgeTakeOver(id) {
    if (!control().viewOnly) { const row = tabs().find(item => (item.chromeId ?? item.targetId) === id); if (row) await pick(row); }
    paintControl(); badge?.nudge();
    return { blocked:true };
  }
  /** 窓・タブの切り替えの失敗。サーバーの code（no-tab などの生の字）を画面へ出さず、理由の文か既定の文にする */
  // i18n-dynamic: browser.chromeWindow.reasons.
  const pinFailed = error => { const key = `browser.chromeWindow.reasons.${error?.code ?? error?.message}`; notify(has(key) ? t(key) : t('browser.chromeWindow.pinFailed')); };
  /**
   * タブの ⋮ と右クリックの今のタブの操作。ファイル・フォルダーのページはファイルの操作（web/file-preview.mjs の tabMenu）、
   * Web のページは「既定のブラウザーで開く」（URL）。リモートの画面では外で開く操作を出さない（モック v6 の 9）
   */
  const tabMenu = tab => {
    // 保存した版（kind:'viz'）は束の印（vizHash・entry）が要るので、タブをそのまま渡す
    if (tab?.page?.kind === 'viz') return deps.preview?.tabMenu?.(tab) ?? [];
    const page = tab?.page?.path && ['file', 'dir', 'html'].includes(tab.page.kind) ? { path:tab.page.path, kind:tab.page.kind === 'dir' ? 'directory' : 'file' } : null;
    if (page) return deps.preview?.tabMenu?.({ ...tab, page }) ?? [];
    if (tab?.page || !/^https?:\/\//i.test(tab?.url ?? '') || !osActions()) return [];
    return [{ label:t('browser.openExternal'), icon:menuIcon('web'), onClick:() => openExternalLink(tab.url) }];
  };
  const discard = tab => !tab?.dirty || (deps.confirm ?? globalThis.confirm)(t('tabs:display.discard'));
  async function openInput(input, sessionId, replace = null, returning = false) {
    touchSession(sessionId);
    if (!pagesFor(sessionId)) return null;
    let kind, path, vizHash, entry, title, line, url, timing;
    if (input) {
      let own = hostPages.known(sessionId);
      if (!own) own = await hostPages.origin(sessionId);
      let parsed; try { parsed = new URL(input, own); } catch {}
      // 隔離の origin の名前（localhost と <印>.localhost。core/isolated-origins.mjs）
      const isolatedHost = parsed && (parsed.hostname === 'localhost' || /^[a-z0-9][a-z0-9-]{0,61}\.localhost$/i.test(parsed.hostname));
      const page = parsed && (parsed.origin === own || (parsed.hostname === 'localhost' && parsed.port === String(pagePort))) && /^\/_pleiad\/s\/([^/]+)\/(file|dir|git|plugins|new|attachment)$/.exec(parsed.pathname);
      const viz = isolatedHost && /^\/viz\/([0-9a-f]{64})\/(.+)$/.exec(parsed.pathname);
      if (page && decodeURIComponent(page[1]) === sessionId) {
        kind = page[2]; path = parsed.searchParams.get('path'); line = parsed.searchParams.get('line');
        // A returned absolute Markdown path is inspected by pageOpen itself.
        if (returning && kind === 'file' && parsed.origin === location.origin && !parsed.searchParams.has('base') &&
            /^(?:[a-z]:[\\/]|\/).+\.(md|markdown)$/i.test(path)) {
          timing = { id:crypto.randomUUID().replaceAll('-', '').slice(0,16), start:performance.now() };
        } else if (path && ['file', 'dir'].includes(kind)) {
          const resolved = await operations.resolvePath({ sessionId, path, base:parsed.searchParams.get('base') || undefined });
          path = resolved.path; kind = resolved.kind === 'directory' ? 'dir' : 'file';
        }
      }
      else if (viz) { kind = 'viz'; vizHash = viz[1]; entry = decodeURIComponent(viz[2]); title = parsed.searchParams.get('title'); }
      else if (isolatedHost && /^\/f\//.test(parsed.pathname)) {
        kind = 'html'; url = parsed.href; title = parsed.searchParams.get('title');
        // 鍵を開いて中身のファイルを引く（アドレスバーのパンくず・ツリー・変化の見張り。pageResolve はサーバーが登り直す）
        const resolved = await operations.resolvePage({ sessionId, url:parsed.href }).catch(() => null);
        if (resolved?.kind === 'html') path = resolved.path;
      }
      else if (/^(?:[a-z]:[\\/]|[./~])/i.test(input)) { const resolved = await operations.resolvePath({ sessionId, path:input }); kind = resolved.kind === 'directory' ? 'dir' : 'file'; path = resolved.path; }
      else return null;
    }
    // 置き換え先のタブ自身と同じパスなら、そのタブを読み直す（アドレスバーに同じパスを入れ直した）。別のタブが持っているパスならそのタブへ移る
    const existing = path && (pages.list(sessionId).find(tab => tab !== replace && tab.page?.kind !== 'viz' && samePath(tab.page?.path, path))
      ?? (replace && replace.page?.kind !== 'viz' && samePath(replace.page?.path, path) ? replace : null));
    // 開いているファイルをもう一度開く操作は、前面へ出して読み直す（入力のあるタブだけ「更新を表示」）。新しいタブの「最近のファイル」も増やす
    if (existing) { if (sessionId === session()) await pick(existing); pages.refresh(existing); refreshNewTabs(sessionId); return existing; }
    if (replace && !discard(replace)) return replace;
    const tab = await pages.open({ sessionId, kind:kind ?? 'new', path, vizHash, entry, title, line, url, timing }, replace);
    tab.mode = 'page'; if (sessionId === session()) await pick(tab);
    if (path) refreshNewTabs(sessionId, tab); return tab;
  }
  /** 開いた・開き直したファイルを「最近のファイル」へ載せるため、その会話の新しいタブを読み直す（見えていなければ選んだときに読む） */
  function refreshNewTabs(sessionId, except = null) { for (const tab of pages.list(sessionId)) if (tab !== except && tab.local && tab.page?.kind === 'new') pages.refresh(tab); }
  async function navigate(action, args = {}) {
    // 窓へ移したタブを閉じるなど、いま映している会話ではない会話のタブへの操作は args.sessionId でその会話を指す
    const owner = typeof args.sessionId === 'string' && args.sessionId ? args.sessionId : null;
    const sessionId = owner ?? session(); if (!sessionId) return;
    const here = sessionId === session();
    const list = () => here ? tabs() : allTabs(sessionId);
    const tab = list().find(item => item.targetId === args.targetId) ?? (args.targetId == null && here ? current() : null);
    const { sessionId: _owner, ...forward } = args;
    if (action === 'tree') { explorer?.toggle(); return {}; }
    // 対象のタブがもう無い（閉じた・別の会話へ移った）: 今のタブを代わりに閉じたり、サーバーへ送ったりしない
    if (!tab && args.targetId != null) return {};
    if (action === 'new' || action === 'home') {
      const pending = beginLoad({ pending:true });
      const opened = await openInput(args.input, sessionId, null, args.returning).catch(error => { if (loadTicket === pending) clearLoading(); throw error; });
      if (loadTicket === pending) clearLoading();   // pick が具体的な待ちへ替えていなければ下ろす
      if (opened) { if (here) chrome()?.open?.(); return opened; }
    }
    if (tab?.local) {
      if (action === 'close') {
        // 映像で出している AI のタブは閉じない。端末内のページを出している間は、端末内のタブだけ閉じる（Chrome の AI のタブは AI に残す）
        if (tab.mode === 'chrome' && viewOnlyTab(sessionId, tab.chromeId)) return nudgeTakeOver(tab.chromeId);
        if (!discard(tab)) return {};
        if (tab.chromeId && !viewOnlyTab(sessionId, tab.chromeId)) { const closed = await chromeNavigate({ sessionId, targetId:tab.chromeId, action:'close' }); if (closed?.blocked) return closed; }
        if (loadTicket?.targetId === tab.targetId) clearLoading();
        dropFrame(tab.targetId); pages.close(tab);
        if (activeOf(sessionId)?.targetId === tab.targetId) {
          activeTabs.delete(sessionId);
          const rest = list();
          if (rest.length) { if (here) await pick(rest[0]); else activeTabs.set(sessionId, { sessionId, targetId: rest[0].targetId }); }
          else if (here) await openInput(null, sessionId);
        }
        return {};
      }
      if (action === 'navigate') {
        const opened = await openInput(args.input, sessionId, tab, args.returning); if (opened) return opened;
        if (!discard(tab)) return tab;
        // AI のタブ（見るだけ）は動かさず、新しい人のタブで開く
        const result = await chromeNavigate({ sessionId, targetId:tab.chromeId, action:tab.chromeId && !viewOnlyTab(sessionId, tab.chromeId) ? 'navigate' : 'new', input:args.input });
        if (result?.blocked) return result;
        // 移動は既存タブに届いていれば targetId の返らない古い応答でも同じタブ（P1）。新規は返る ID が要る
        const targetId = result?.targetId ?? tab.chromeId;
        if (!targetId) throw new Error('NO_WINDOW');
        const remote = (rows.get(sessionId) ?? []).find(item => item.targetId === targetId) ?? { sessionId, targetId, url:args.input, title:args.input };
        rows.set(sessionId, [...(rows.get(sessionId) ?? []).filter(item => item.targetId !== remote.targetId), remote]);
        dropFrame(tab.targetId); pages.close(tab);
        if (here) await pick(remote); else activeTabs.set(sessionId, { sessionId, targetId: remote.targetId });
        return remote;
      }
      if (action === 'view' && tab.page?.kind === 'html') {
        // 隔離の HTML のプレビュー/原文は ?view= の張り直し（映像の中のタブは同じ URL へ移す）
        if (tab.mode === 'chrome' && viewOnlyTab(sessionId, tab.chromeId)) return nudgeTakeOver(tab.chromeId);
        pages.view(tab, args.view);
        if (tab.mode === 'chrome' && tab.chromeId) await chromeNavigate({ sessionId, targetId:tab.chromeId, action:'navigate', input:tab.url });
        return {};
      }
      if (tab.mode !== 'chrome') {
        if (action === 'reload') { if (discard(tab)) pages.reload(tab); return {}; }
        if (action === 'view') {
          const here = frames.get(tab.targetId);
          if (here) { pages.viewSeen(tab, args.view); here.url = tab.url; pageCommand(here, { type:'view', view:args.view }); }
          return {};
        }
        if (action === 'back' || action === 'forward') {
          // 隔離の origin のページは、親が持つ文書の中の履歴（histTrail）を動かす。枠の中の history は
          // 鍵の替わり・読み直し・つなぎ直しで失われるので頼らない（指摘 1）。
          // 枠の中の履歴は使わず、橋のない文書も含めて親が持つ履歴 URL を読み直す。
          const here = frames.get(tab.targetId);
          if (here && ['html', 'viz'].includes(tab.page?.kind)) {
            const dir = action === 'back' ? -1 : 1;
            const target = pages.histPeek(tab, dir);
            if (target) {

              // Navigation uses the parent-owned URL so missing bridges and source documents work too.
              here.url = target; here.pendingNav = null; here.loaded = false; loadFrame(here, target);
              pages.histGo(tab, dir);
              return {};
            }
          }
          if (discard(tab)) await pages.travel(tab, action === 'back' ? -1 : 1); return {};
        }
      }
    }
    // 端末内タブでない HTML の Chrome タブ（リモート・エージェントの窓）も ?view= で原文を出せる
    // 引き継ぐ前の AI のタブ（映像は見るだけ）: 戻る・進む・再読み込み・閉じる・表示の切り替えは送らず [引き継ぐ] を促す。
    // アドレスバーに打った URL は AI のタブを動かさず、新しい人のタブで開く（ファイルのパスは new の openInput が今までどおり端末内のタブで開く）。
    const remoteId = tab?.chromeId ?? (tab?.local ? undefined : tab?.targetId);
    if (action !== 'new' && action !== 'home' && viewOnlyTab(sessionId, remoteId)) return action === 'navigate' ? navigate('new', { input:args.input }) : nudgeTakeOver(remoteId);
    if (action === 'view' && !tab?.local && tab?.page?.kind === 'html' && tab.url) {
      const at = new URL(tab.url);
      if (args.view === 'source') at.searchParams.set('view', 'source'); else at.searchParams.delete('view');
      const moved = await chromeNavigate({ sessionId, targetId:tab.targetId, action:'navigate', input:at.href });
      if (moved?.targetId) await pick(tabs().find(item => item.targetId === moved.targetId) ?? { targetId:moved.targetId });
      return moved;
    }
    const result = await chromeNavigate({ sessionId, targetId:tab?.chromeId ?? (tab?.local ? undefined : tab?.targetId), action, ...forward,
      ...(tab?.local && forward.targetId ? { targetId:tab.chromeId } : {}) });
    if (result?.targetId) {
      const found = list().find(item => item.targetId === result.targetId) ?? { targetId:result.targetId };
      if (here) await pick(found); else activeTabs.set(sessionId, { sessionId, targetId: result.targetId });
    }
    return result;
  }
  // ---- 読み込み線・タブの印・骨組み（PC もスマホも。待ちが 150ms を超えたら出し、中身が届くか失敗するまで続ける。古い応答では下ろさない） ----
  const loadLine = document.createElement('div'); loadLine.className = 'bu-load'; hide(loadLine);
  let loadTicket = null, loadShowTimer = 0, loadCutTimer = 0, loadShown = false;
  function beginLoad(ticket) {
    clearTimeout(loadShowTimer); clearTimeout(loadCutTimer);
    loadTicket = { sessionId:session(), ...ticket }; loadShown = false; setShownOnChange(loadLine, false, { kind: 'fast' });
    const captured = loadTicket;
    loadShowTimer = setTimeout(() => { if (loadTicket === captured) { loadShown = true; setShownOnChange(loadLine, true, { kind: 'fast' }); paint(); } }, loadDelay);
    // 応答が無いまま続く待ちは、この上限で失敗とみなす（長い待ちでも見た目は変えない）
    loadCutTimer = setTimeout(() => { if (loadTicket === captured) giveUp(captured); }, loadLimit);
    return loadTicket;
  }
  function clearLoading(ticket = null) {
    if (ticket && loadTicket !== ticket) return;
    clearTimeout(loadShowTimer); clearTimeout(loadCutTimer);
    const was = loadShown; loadTicket = null; loadShown = false; setShownOnChange(loadLine, false, { kind: 'fast' });
    if (was) paint();
  }
  /** 上限まで待っても届かなかった。線と印を止め、最初の読み込みなら「読み込めませんでした」を出す（読み直しは前の中身を残す） */
  function giveUp(ticket) {
    const entry = ticket.local ? frames.get(ticket.targetId) : null;
    if (entry && (isolated(entry) ? entry.loaded !== true : entry.shown !== true)) entry.failed = true;
    if (entry) { entry.rereading = false; entry.rereadQueued = false; entry.checkActivity = false; entry.scrollSaved = null; }   // 返事の無い橋・来ない load で、読み直し中のまま残さない
    clearLoading(ticket);
    if (entry) paintLocal();
  }
  /** 待っているタブ（印を脈打たせる）。Chrome のタブは映像側の tab.loading が持つ */
  const busyTarget = () => (loadShown && loadTicket?.local && loadTicket.sessionId === session() ? loadTicket.targetId : null);
  async function pick(tab) {
    const selection = { sessionId:session(), targetId:tab.targetId };
    activeTabs.set(selection.sessionId, selection);
    touchSession(selection.sessionId);
    clearLoading();   // 前の待ち（別のタブへ替えた・古い線）はここで下ろす
    closeOverview();
    if (tab.local && tab.mode !== 'chrome') {
      chrome()?.cancelTabPin?.();
      const entry = frames.get(tab.targetId);
      if (!settled(entry)) beginLoad({ targetId:tab.targetId, local:true });
      paint(); return;
    }
    try {
      const target = tab.chromeId ?? tab.targetId;
      // AI が操作中のタブを選ぶ = エージェントを追う（固定を解く。専用の追うボタンは無い）
      const follow = target != null && target === chrome()?.screencastState?.agentTabId;
      const pin = follow ? { windowId:null, tabId:null } : { windowId:tab.windowId ?? null, tabId:target };
      // 最初の絵が届くまでの骨組み（150ms を超えたら）。もう映しているタブで絵が来ないときは、線も出さない（60 秒残さない）
      if (chrome()?.expectFrame?.({ tabId:target, follow }) !== false) beginLoad({ targetId:tab.targetId, chrome:target, follow });
      const pending = chrome()?.pinTab ? chrome().pinTab(selection.sessionId, pin) : operations.pinWindow({ sessionId:selection.sessionId, ...pin });
      paint(); await pending;
    } catch (error) { if (activeOf(selection.sessionId) === selection) { clearLoading(); chrome()?.cancelFrameWait?.(); } pinFailed(error); }
  }
  async function display(mode) {
    let tab = current(); if (!tab) return;
    if (mode === 'page') {
      if (!tab.local) {
        if (!tab.page || tab.page.kind === 'web') return;   // 外の URL のタブは「ページ」へ戻せる対象を持たない
        const original = tab, request = { sessionId:session(), ...tab.page, title:tab.page.title ?? tab.title };
        // 隔離の origin のタブは URL の形から開き直す。可視化は束の入口（sub.html など）を、HTML のファイルは鍵の URL を引き継ぐ
        if (tab.page.kind === 'viz') {
          const seg = /^\/viz\/[0-9a-f]{64}\/(.+)$/.exec(new URL(tab.url).pathname);
          if (seg) request.entry = decodeURIComponent(seg[1]);
        }
        // 元の HTML は、ファイルが分かればほかのファイルと同じファイルのページ（共通のプレビュー）で開く。分からなければ鍵の URL のまま
        if (tab.page.kind === 'html') { if (tab.page.path) request.kind = 'file'; else request.url = tab.url; }
        tab = await pages.open(request); tab.chromeId = original.targetId; tab.chromeUrl = tab.url;
      }
      tab.mode = 'page'; await pick(tab); return;
    }
    if (!tab.local) return;
    // 隔離の origin のページ（可視化・HTML のファイル）は鍵・束の印の URL のまま映像へ開く（P9）
    const isolated = ['viz', 'html'].includes(tab.page?.kind);
    let input = isolated ? tab.url : tab.page?.path;
    // HTML のファイルは、ページではファイルのページ（共通のプレビュー）、映像では元の HTML を鍵の URL で出す（映像を動かすときだけ鍵を取る）
    const moves = !tab.chromeId || (tab.chromeUrl && tab.chromeUrl !== tab.url);
    if (moves && tab.page?.kind === 'file' && htmlFile(tab.page.path)) {
      const opened = await pageOpen({ sessionId:session(), kind:'html', path:tab.page.path, tab:tab.targetId });
      input = isolatedHtmlUrl(opened?.url);
      if (!input) throw new Error('invalid-url');
    }
    if (!input && tab.page?.kind !== 'new') {
      if (!pagePort) throw new Error('NO_WINDOW');
      const url = new URL(tab.url); url.hostname = 'localhost'; url.port = String(pagePort); input = url.href;
    }
    if (!tab.chromeId) {
      const result = await operations.navigate({ sessionId:session(), action:'new', input });
      if (!result?.targetId) throw new Error('NO_WINDOW');
      tab.chromeId = result.targetId;
    }
    // 引き継ぐ前の AI のタブ（見るだけ）は動かさず、今のページのまま映像へ戻す
    if (viewOnlyTab(session(), tab.chromeId)) { tab.mode = 'chrome'; await pick(tab); return; }
    if (tab.chromeUrl && tab.chromeUrl !== tab.url) { const moved = await chromeNavigate({ sessionId:session(), targetId:tab.chromeId, action:'navigate', input }); if (moved?.blocked) return; }
    tab.chromeUrl = tab.url; tab.mode = 'chrome'; await pick(tab);
  }
  /** [引き継ぐ]: 映像の AI のタブを、窓を出さずにこの画面の人の操作にする。スマホは映像の箱の大きさを添える。押したら入力を映像へ移す */
  async function takeOver() {
    const sessionId = session(); if (!sessionId) return;
    const hostId = chrome()?.hostId;
    const size = phone() ? await chrome()?.measure?.().catch(() => null) : null;
    if (sessionId !== session() || hostId !== chrome()?.hostId) return;
    // 画面が映している AI のタブを添える。サーバーの AI のタブと違えば（入れ違い）引き継がず、届く状態で描き直す
    const tabId = control().agentTab ?? undefined;
    await operations.takeOver({ sessionId, ...(hostId ? { hostId } : {}), by:'screen', tabId, ...(size ?? {}) }).catch(failed);
    paint();
    chrome()?.focusScreen?.();
  }
  /** 映像の操作状態。agentUsed: この会話のエージェントがブラウザーを使っている（使っていなければ入口を出さない）。anyHuman: 会話に人が触っているタブがある（見ているタブとは無関係） */
  function control() {
    const live = chrome()?.screencastState, sessionId = session(), tab = current(), agentTab = live?.agentTabId ?? null;
    const store = deps.controlStore?.get?.(sessionId)?.state ?? 'idle';
    const anyHuman = holderStore.anyHuman(sessionId);
    const held = tab ? holderOf(sessionId, tab.chromeId ?? tab.targetId) : { holder:'ai' };
    // 映像に映っているのが AI のタブか。AI のタブは、人が引き継ぐ（持ち手が人になる）までは見るだけ。端末内のページを出している間は映像ではない
    const page = Boolean(tab?.local && tab.mode !== 'chrome');
    const videoTab = page ? null : (live?.tabId ?? tab?.chromeId ?? tab?.targetId ?? null);
    const aiView = agentTab != null && videoTab === agentTab;
    return { sessionId, tab, held, agentTab, store, anyHuman, aiView, viewOnly:aiView && holderOf(sessionId, agentTab).holder !== 'human', agentUsed:store !== 'idle' || agentTab != null };
  }
  const mac = typeof navigator !== 'undefined' && /Mac/.test(navigator.platform);
  // タブの列の右端の ✖ はパネルを閉じる（開いている間は頭のアイコンを隠し、ここへ受け渡す）
  const strip = createTabStrip({ presentation:deps.createBrowserTabPresentation(), label:tabLabel, onPick:pick, onClose:tab => navigate('close', { targetId:tab.targetId }).catch(failed), onNew:() => navigate('new').catch(failed),
    onPanelClose:() => { chrome()?.close(); deps.focusEntry?.(); }, shortcut:{ label:browserShortcutLabel(mac), aria:mac ? 'Meta+Shift+B' : 'Control+Shift+B' },
    // タブの右クリック: 今のタブの操作、その下に再読み込み・タブを閉じる（モック v6 の「タブを右クリック」。題は付けない）
    onMenu(tab, event) {
      event.preventDefault();
      const items = tabMenu(tab);
      showMenu(event.clientX, event.clientY, [...items, ...(items.length ? [{ sep:true }] : []),
        { label:t('tabs:address.reload'), icon:menuIcon('reload'), onClick:() => navigate('reload', { targetId:tab.targetId }).catch(failed) },
        { label:t('tabs:strip.closeTab'), icon:menuIcon('close'), onClick:() => navigate('close', { targetId:tab.targetId }).catch(failed) }]);
    },
    });
  // ダウンロードの入口（PC は ⋮ の左のボタン、スマホは ⋮ のメニューの項目）と一覧。docs/specs/web.md
  const downloads = createDownloadsUi({ cancelDownload: operations.cancelDownload, mountRows: deps.mountDownloadRows, session, store:deps.downloadStore, preview:() => deps.preview, phone:() => phone(), notify });
  const address = createAddressBar({ mobile: phone, mountToolbar: deps.mountAddressToolbar, mountSuggestions: deps.mountAddressSuggestions, mountLocation: deps.mountAddressLocation, navigate, cwd:() => workingDirectory(session()), extra:[downloads.button], suggest:input => operations.address({ sessionId:session(), input }), onClose:() => chrome()?.close(), onTabs:() => showOverview(),
    // 元の HTML のタブの、外で開く印（アドレスの右端。OS の操作はサーバーのある PC の画面だけ）
    externalFor:tab => (tab?.page?.kind === 'html' || (tab?.page?.kind === 'file' && htmlFile(tab.page.path))) && tab.page.path && osActions(tab.sessionId)
      ? () => deps.preview?.openExternal?.({ path:tab.page.path, sessionId:tab.sessionId }) : null,
    onDisplay:(anchor, tab) => { const rect = anchor.getBoundingClientRect(); showMenu(rect.left, rect.bottom, [
      { label:t('tabs:display.page'), checked:tab?.local && tab.mode !== 'chrome', disabled:!tab?.page || tab.page.kind === 'web', onClick:() => display('page').catch(failed) },
      { label:t('tabs:display.chrome'), checked:!tab?.local || tab.mode === 'chrome', onClick:() => display('chrome').catch(failed) },
    ]); },
    onMenu:(anchor, shown) => addressMenu(anchor, { ...shown, go:action => navigate(action).catch(failed), setView:view => address.setView(view),
      extra:[...tabMenu(shown.tab), ...(chrome()?.browserMenuItems?.(anchor) ?? [])], close:() => chrome()?.close() }) });
  /**
   * アドレスバーの ⋮。ページと Chrome の映像で同じ並びにする:
   * 新しいタブ・（スマホ）戻る・進む・再読み込み・（表示の切り替えを隠したとき）原文を表示・ファイルの操作・（PC）パネルを閉じる。
   * スマホは左上の ‹ で会話へ戻るので「パネルを閉じる」は出さない。見出しは付けない（モックに無い）
   */
  function addressMenu(anchor, { tab, view, viewHidden, go, setView, extra, close }) {
    const icon = menuIcon;
    const items = [];
    // スマホは戻る・進む・再読み込みをアドレスバーから外したので、メニューの頭にアイコンの 1 段で置く（モック v6 の phone-menu）
    if (phone()) items.push({ tools:['back', 'forward', 'reload'].map(action => ({ label:t(`tabs:address.${action}`), icon:icon(action),
      disabled:action === 'back' ? !tab?.canGoBack : action === 'forward' ? !tab?.canGoForward : !tab, onClick:() => go(action) })) });
    items.push({ label:t('tabs:strip.new'), icon:icon('plus'), onClick:() => go('new') });
    const download = phone() ? downloads.menuItem() : null;
    if (download) items.push({ ...download, icon:icon('download') });
    if (viewHidden && hasFileViews(tab)) items.push({ sep:true }, { label:t('tabs:address.showSource'), icon:icon('source'), checked:view === 'source', onClick:() => setView(view === 'source' ? 'preview' : 'source') });
    if (extra.length) items.push({ sep:true }, ...extra);
    if (!phone()) {
      items.push({ sep:true });
      items.push({ label:t('tabs:address.closePanel'), icon:icon('panel'), onClick:close });
    }
    const box = anchor.getBoundingClientRect(); showMenu(box.left, box.bottom + 4, items);
  }
  // ---- 上の行の会話の切替（共有 combo。窓番号と「エージェントを追う」は出さない。承認済み 2026-11-08） ----
  /** 上の行に出す会話: この会話と、窓のある直接の子の会話（映している子は窓が無くても）。2 つ以上のときだけ */
  function convList() {
    const owner = currentSession(), shown = session();
    if (!owner) return [];
    // 作業のダイアログの中の欄は、左の一覧で選んだ子の会話のタブだけを映す（ほかの会話へは左の一覧で替える）。
    // メインの会話（owner）と映す子（shown）が別になるので、下の規則に任せると「子の会話」の切替が出てしまう
    if (deps.preview?.mounted?.()) return [];
    const list = [{ sessionId: owner, label: t('browser.chromeWindow.thisConversation') }];
    for (const row of deps.conversations?.() ?? []) {
      if (!row?.taskId || !row.sessionId || row.sessionId === owner) continue;
      if (!(row.windows > 0) && row.sessionId !== shown) continue;
      list.push({ sessionId: row.sessionId, label: row.title || t('browser.chromeWindow.childUntitled') });
    }
    if (shown && !list.some(conv => conv.sessionId === shown)) list.push({ sessionId: shown, label: t('browser.chromeWindow.childUntitled') });
    return list.length < 2 ? [] : list;
  }
  /** 会話の切替: 会話は移らず、映像だけその会話の Chrome へ替える */
  function onPickConv(id) { if (id && id !== session()) chrome()?.open?.(null, { target: id }); }
  const convOptions = () => convList().map(row => ({ value: row.sessionId, label: row.label }));
  const conv = createCombo({ ariaLabel: t('browser.chromeWindow.pickConversation'), cls: 'bu-conv', strict: true, options: convOptions,
    onCommit: id => onPickConv(id) });
  const convRun = runMark(); hide(convRun); conv.root.prepend(convRun);
  /** 上の行の切替を今の状態にする（選ぶ会話・動いている印） */
  function paintSwitch() {
    if (!enabled) return;
    const shown = session(), convs = convList();
    setShownOnChange(conv.root, convs.length >= 2);
    if (convs.length >= 2) conv.set(shown);
    const running = shown ? windowsTbl?.operating?.(shown) === true : false;
    setShownOnChange(convRun, running, { kind: 'fast' });
  }
  // [窓で開く]（頭の右端）・タブを外へ drag して窓にする・窓から「右パネルに入れる」で戻ってくる（web/panel-windows.mjs）
  const panelWindows = createPanelWindows({
    strip:strip.root, tabs, current, label:tabLabel, notify, phone, session,
    framePorts:() => { const port = deps.ownIsolatedPort ? deps.ownIsolatedPort() : isolatedPort; return Number.isInteger(port) ? [port] : []; },   // 窓の iframe に入れてよい隔離のリスナーのポート（手元のホストのもの）
    hostOf, originOf:hostPages.known,
    pageRequest:deps.onPageRequest ? (request, scope) => deps.onPageRequest(request, scope) : null,   // 窓の中のページの頼み（右パネルの iframe と同じ処理へ）
    release:async (tab, item) => {
      // AI のブラウザーのタブ: 会話の Chrome のタブは閉じず、映像を窓へ移す（右パネルの列から外れる）
      if (item.kind === 'chrome' && relay) { relay.forHost(item.hostId).hold(item.sessionId); return; }
      // タブを持っている会話（子の会話のタブなら子）へ閉じる操作を送る。いま映している会話ではない
      const owner = typeof tab.sessionId === 'string' && tab.sessionId ? tab.sessionId : session();
      const only = allTabs(owner).length === 1;
      await navigate('close', { targetId:tab.targetId, sessionId:owner });
      if (only && owner === session()) chrome()?.close();   // 最後の 1 枚が窓へ出たら、空のパネルは残さない
    },
    receive:async (url, title, sessionId, kind = null, hostId = null) => {
      if (kind === 'chrome') { if (sessionId) relay?.forHost(hostId).release(sessionId); return; }
      if (hostId) {
        // 窓の view はそのホストの端末内プロキシの origin で読んでいた。右パネルでは同じページを、右パネル用の origin で開く
        if (otherHostOf(sessionId) !== hostId) return;
        const at = new URL(url, location.href);
        if (at.pathname.startsWith('/_pleiad/s/')) url = at.pathname + at.search + at.hash;
      }
      const owner = typeof sessionId === 'string' && sessionId ? sessionId : session();
      const openForOwner = () => Boolean(owner && owner !== session() && commentScopeOf(owner));
      // 空の「新しいタブ」だけが残っていれば、そこへ開く（最後の 1 枚が窓へ出たあとに残る空のタブを、戻ってきたとき増やさない）
      const blank = owner && allTabs(owner).length === 1 && allTabs(owner)[0]?.page?.kind === 'new' ? allTabs(owner)[0] : null;
      if (blank && /\/new$/.test(new URL(url, location.href).pathname)) { if (owner === session()) chrome()?.open?.(); return; }   // 戻ってきたのも空のタブなら、増やさず開くだけ
      const opened = await navigate(blank ? 'navigate' : 'new', { input:url, ...(remoteBridge(globalThis) ? { returning:true } : {}), ...(owner ? { sessionId:owner } : {}), ...(blank ? { targetId:blank.targetId } : {}) })
        .catch(error => { if ((error?.code ?? error?.message) !== 'SESSION_NOT_FOUND') failed(error); });
      if (opened?.local && opened.mode !== 'chrome') {
        if (!pageHost.isConnected) chrome()?.preparePage?.(pageHost);
        ensureLocalFrame(opened);
      }
      // 空のタブを使い回す navigate は、new と違って自分では欄を開かない。
      if (blank && opened && owner === session() && !chrome()?.isOpen?.()) chrome()?.open?.();
      if (!openForOwner() || !opened) return;
      chrome()?.open?.(null, { target:owner });
      if (opened.local && session() === owner) await pick(opened);
    },
  });
  relay = createChromeWindowRelay({
    bridge:desktopBridge(globalThis)?.previewWindows, operations, operationsFor:deps.relayOperations, otherHostOf:deps.otherHostOf,
    createView:heldView, describe:describeHeld, refused:refusedHeld,
    onHold:vacate, onChange:() => { if (enabled) paint(); }, openPanel:reopenVideo, held:deps.heldChrome,
  });
  // 主の画面で同じ番号の別の会話を開いても、窓の見出しと持ち手は元の接続の知らせだけで更新する。
  function heldView(sessionId, current) {
    const holders = createTabHolderStore(), tabs = new Map();
    if (current) {
      for (const tab of rows.get(sessionId) ?? []) tabs.set(tab.targetId, tab);
      for (const item of holderStore.held(sessionId)) holders.event({ ...item, type:'tab:holder', sessionId });
    }
    return {
      tabs, holders, name:current ? deps.agentName?.(sessionId) || '' : '',
      store:current ? deps.controlStore?.get?.(sessionId)?.state : null,
      event(event) {
        holders.event(event);
        if (event.type === 'chromeControl') this.store = event.state;
        if (event.type !== 'tab:info') return;
        if (event.reset) {
          tabs.clear();
          for (const tab of event.tabs ?? []) tabs.set(tab.targetId, tab);
        } else if (event.removed) tabs.delete(event.targetId);
        else tabs.set(event.targetId, event);
      },
    };
  }
  /** 窓のタブの見出し（右パネルの札と同じ決まり。paintControl）。state は窓が見ている映像の状態 */
  function describeHeld(sessionId, live, view, current) {
    if (current) view.name = deps.agentName?.(sessionId) || view.name;
    const agentTab = live?.agentTabId ?? null, videoTab = live?.tabId ?? null;
    const viewOnly = agentTab != null && videoTab === agentTab && view.holders.holderOf(sessionId, agentTab).holder !== 'human';
    const row = view.tabs.get(videoTab);
    const badge = viewOnly ? { visible:true, mode:'ai', name:view.name } : { visible:view.holders.anyHuman(sessionId) && view.store !== 'paused', mode:'human' };
    return { viewOnly, badge, url:row?.url ?? '', title:row?.title ?? '' };
  }
  /** 窓のタブの入力・行き先をサーバーが「見るだけ」と断った: 持ち手を AI に戻して描き直す（窓の札は sync で [引き継ぐ] になる） */
  function refusedHeld(sessionId, tabId) {
    if (tabId) holderStore.event({ type:'tab:holder', sessionId, targetId:tabId, holder:'ai' });
    if (enabled) paint();
  }
  /** 映像を窓へ移した: 右パネルがその会話の映像を映していたら、端末内のページへ替えるか、ほかに無ければ閉じる */
  function vacate(sessionId) {
    for (const tab of pages.list(sessionId)) if (tab.mode === 'chrome') tab.mode = 'page';
    const chosen = activeOf(sessionId);
    if (chosen && !pages.list(sessionId).some(tab => tab.targetId === chosen.targetId)) activeTabs.delete(sessionId);
    if (!enabled || session() !== sessionId || !chrome()?.isOpen?.()) return;
    const next = pages.list(sessionId)[0];
    if (next) void pick(next); else chrome()?.close();
  }
  /** 窓から戻ってきた: 右パネルでその会話の映像を開き、窓が見ていたタブを選ぶ（別の会話を見ているときは欄を開かず、開いている欄の会話も替えない） */
  function reopenVideo(sessionId, live) {
    activeTabs.delete(sessionId);
    const shown = chrome()?.isOpen?.() && session() === sessionId;
    if (!shown && !commentScopeOf(sessionId)) return false;
    if (!shown) chrome()?.open?.(null, sessionId === currentSession() ? {} : { target:sessionId });
    if (session() !== sessionId) return;
    const list = allTabs(sessionId);
    const row = list.find(item => !item.local && item.targetId === live?.tabId) ?? list.find(item => !item.local);
    if (row) void pick(row); else if (enabled) paint();
  }
  const tabRow = document.createElement('div'); tabRow.className = 'bu-tabrow';
  tabRow.append(conv.root, ...strip.items.slice(0, -1), panelWindows.button, strip.panelClose);
  const root = document.createElement('div'); root.className = 'bu-chrome'; root.append(tabRow, address.root);
  address.root.append(loadLine);
  // ---- スマホの一覧（[N]）: 上段は閉じる・会話の切替・＋。カードは選んだ会話のタブだけ ----
  const overview = document.createElement('div'); overview.className = 'bu-overview'; hide(overview);
  const ovConv = createCombo({ ariaLabel: t('browser.chromeWindow.pickConversation'), cls: 'bu-conv', strict: true, options: convOptions,
    onCommit: id => onPickConv(id) });
  root.append(overview, downloads.pop, downloads.sheet);
  // 一覧を開いているか。隠す動きの間は hidden がまだ外れているので、hidden ではなくここで持つ
  let badge = null, overviewContent = null, overviewOn = false;
  const thumbnail = ({ sessionId, targetId }) => operations.address({ sessionId, input: '', targetId, thumbnail: true });
  function paintOverview() {
    if (!overviewOn) return;
    const convs = convList();
    if (convs.length >= 2) ovConv.set(session());
    const shown = session();
    const props = {
      tabs: tabs(), current: current()?.targetId, label: tabLabel, thumbnail, translate: t, onPick: pick,
      onCloseList: () => { closeOverview(); paintControl(); },
      onNew: () => { closeOverview(); navigate('new').catch(failed); },
      conversation: { picker: ovConv.root, visible: convs.length >= 2, running: shown ? windowsTbl?.operating?.(shown) === true : false },
      onClose: tab => {
        void navigate('close', { targetId: tab.targetId }).then(result => {
          if (result?.blocked || session() !== tab.sessionId) return;
          if (!overviewOn) showOverview();
          else paintOverview();
        }).catch(failed);
      },
    };
    if (overviewContent) overviewContent.update(props);
    else overviewContent = deps.mountBrowserOverview(overview, props);
  }
  function closeOverview() {
    overviewOn = false;
    // 中身は、隠れ終わってから外す（薄くなる間は見えたまま。その間に開き直したら、そのまま使う）
    setShownOnChange(overview, false).then(() => { if (!overviewOn) { overviewContent?.dispose(); overviewContent = null; } });
  }
  function showOverview() {
    if (overviewOn) { closeOverview(); paintControl(); return; }
    overviewOn = true; setShownOnChange(overview, true);
    downloads.close();
    paintControl(); paintOverview();
  }
  /** 映像の再開操作（アドレスバーのすぐ下の 1 行）を今の状態にする */
  function paintControl() {
    if (!enabled) return;
    const c = control();
    // 人が触っているタブは会話ごとに数える（anyHuman）。PC は別のタブを見ていても「AI に戻す」は消えない。
    // スマホは「II あなたが操作中 [AI に戻す]」を人のタブを開いている間だけ出す（一覧を開いている間も出さない。承認済み 2026-11-08）
    const shown = phone() ? (c.held.holder === 'human' && !overviewOn) : (c.anyHuman && c.store !== 'paused');
    // AI のタブを見ている間は、「<名前> が Chrome を操作中 [引き継ぐ]」を出し続ける（人が引き継ぐと、上の「あなたが操作中 [AI に戻す]」になる。同じ高さで入れ替わる）
    if (c.viewOnly) badge?.update({ visible:!overviewOn, mode:'ai', name:deps.agentName?.(c.sessionId) || '' });
    else badge?.update({ visible:shown, mode:'human' });
    chrome()?.refreshInput?.();   // 見るだけの間は確認・ファイル選び・選択の窓を出さず、引き継いだら開いたままのものを出す
  }
  function paint() {
    relay?.syncWindows();
    const tab = current(), shown = session(), live = chrome()?.screencastState;
    if (loadTicket?.sessionId && loadTicket.sessionId !== shown) clearLoading();   // 別の会話へ映し替えたら、前の待ちは下ろす
    const running = shown ? windowsTbl?.operating?.(shown) === true : false;
    // タブのチップのエージェントの印（弧。エージェントの今のタブは映像の状態が持つ）
    const busy = busyTarget();
    const items = tabs().map(row => {
      const item = row.local || live?.agentTabId == null ? row : { ...row, agent: row.targetId === live.agentTabId, agentRunning: running, agentName: deps.agentName?.(shown) };
      return busy != null && row.targetId === busy ? { ...item, loading:true } : item;
    });
    strip.update(items, tab?.targetId); address.show(tab, items.length); paintControl(); paintLocal(); paintSwitch(); paintOverview(); downloads.paint(); deps.onTabsChange?.();
    globalThis.requestAnimationFrame?.(() => panelWindows.report());   // 帯の位置は、パネルを開く・並べ替えると動く（窓から drag してきたタブの落とし先）
  }
  const pageHost = document.createElement('div'); pageHost.className = 'bu-page-host';
  const frames = new Map(); let local = null, explorer = null;
  // 「更新を表示」: 画面の中のページを読み直す。映像の中に居る HTML のタブは、そちらの Chrome のタブも読み直す（P10）
  function reloadPage() { const tab = current(); if (!discard(tab)) return;
    if (tab?.mode === 'chrome' && tab.chromeId && !viewOnlyTab(tab.sessionId, tab.chromeId)) chromeNavigate({ sessionId:tab.sessionId, targetId:tab.chromeId, action:'reload' }).catch(failed);
    pages.reload(tab); }
  const updateBar = document.createElement('div'); updateBar.className = 'bu-page-update-bar'; hide(updateBar);
  root.append(updateBar);
  const pageStatus = deps.mountBrowserPageStatus({ bar: updateBar, page: pageHost, reload: reloadPage });
  /** 題（?title）は表示だけで文書の違いではない */
  const sameDoc = (a, b) => { if (a === b) return true; try { const x = new URL(a), y = new URL(b); x.searchParams.delete('title'); y.searchParams.delete('title'); return x.href === y.href; } catch { return false; } };
  /** 枠の見せ・隠しを今の選択に合わせる。枠を作ったときも同じ決まりで合わせる（選ばれるまで出さない） */
  function paintFrameVisibility() {
    const tab = current();
    for (const [id, entry] of frames) entry.frame.hidden = id !== tab?.targetId || tab?.mode === 'chrome';
  }
  function frameSource(tab) {
    if (!tab.timing || tab.page?.kind !== 'file') return tab.url;
    const at = new URL(tab.url);
    at.searchParams.set('panelReturn', tab.timing.id);
    return at.href;
  }
  /** 枠に url を読ませる。別ホストのページは、そのホストの外枠を通す（券は外枠が読み込まれてから。shellMessage） */
  function loadFrame(entry, url) {
    if (!loadPageFrame(entry, url, entry.host ? hostPages.known(entry.sessionId) : null)) entry.carrying = entry.shellReady = false;
    carry();
  }
  function dropFrame(targetId) { frames.get(targetId)?.frame.remove(); frames.delete(targetId); carry(); }
  /** この枠のページ（/_pleiad/…）の origin。隔離のページが入っている枠では、ページの知らせとして何も受けない */
  const pageOriginOf = entry => (entry.host ? entry.shell : location.origin);
  const carriers = new Map();   // hostId -> コメント類の知らせを通している枠（同じホストの枠は互いに BroadcastChannel で届くので 1 つだけ）
  function carry() {
    for (const [host, entry] of carriers) if (frames.get(entry.targetId) !== entry || !entry.carrying) { carriers.delete(host); hostChannels.disconnect(host, 'panel'); }
    for (const entry of frames.values()) {
      if (!entry.host || !entry.shellReady || carriers.has(entry.host)) continue;
      const post = message => entry.frame.contentWindow?.postMessage(message, entry.shell);
      carriers.set(entry.host, entry); entry.carrying = true;
      post({ type:'pleiad:shell-carry', on:true });
      hostChannels.connect(entry.host, 'panel', (channel, data) => post({ type:'pleiad:shell-channel', channel, data }));
    }
  }
  /** 外枠（core/remote/host-pages.mjs）だけが送る知らせ。扱ったら true */
  async function shellMessage(entry, data) {
    if (data?.type === 'pleiad:shell-hello') {
      entry.shellReady = true; entry.carrying = false; carry();
      const grant = await hostPages.ticket(entry.host);
      if (grant.origin === entry.shell) entry.frame.contentWindow?.postMessage({ type:'pleiad:shell-open', ticket:grant.ticket, url:entry.url }, entry.shell);
    } else if (data?.type === 'pleiad:shell-load') frameLoaded(entry, data.href);
    else if (data?.type === 'pleiad:shell-channel') hostChannels.receive(entry.host, 'panel', data.channel, data.data);
    else if (data?.type === 'pleiad:shell-refused') throw new Error('NO_WINDOW');
    else return false;
    return true;
  }
  function ensureLocalFrame(tab, fallbackSessionId = session()) {
    const existing = frames.get(tab.targetId);
    if (existing) return existing;
    const frame = document.createElement('iframe'); frame.className = 'bu-local-page'; frame.title = tabLabel(tab);
    frame.setAttribute('referrerpolicy', 'no-referrer');
    const entry = { frame, host:otherHostOf(tab.sessionId ?? fallbackSessionId), shell:null, sessionId:tab.sessionId ?? fallbackSessionId, targetId:tab.targetId, url:tab.url, reload:tab.reload, tab, loaded:false, ready:false, done:false, shown:false, failed:false };
    frames.set(tab.targetId, entry); loadFrame(entry, frameSource(tab)); pageHost.append(frame); paintFrameVisibility();
    frame.addEventListener('load', () => { if (!entry.shell) frameLoaded(entry); });   // 外枠の中のページの読み込みは、外枠が知らせる
    return entry;
  }
  function frameLoaded(entry, href = null) {
      const back = entry.rereading ? entry.scrollSaved : null; entry.scrollSaved = null;   // 読み直す前に中の文書が知らせた位置（読み直し以外では戻さない）
      // 初回の load より前の入力は、活動の通知を頼んだ後に届く。
      entry.checkActivity = !entry.loaded && entry.rereadQueued;
      entry.loaded = true; entry.rereading = false; followLocal(entry, href);
      if (back) pageCommand(entry, { type:'scroll-restore', x:back.x, y:back.y });   // 読み込み直した文書の中で、位置を戻す（橋が少しの間追う）
      // 読み直しの途中に重なった頼みはここで 1 本だけ送る（橋は追っている間、目的地を返す。同時に 2 本走らせて位置を取り違えない）
      if (entry.rereadQueued && !entry.checkActivity) reloadQueued(entry);
      if (entry.failed && isolated(entry)) { entry.failed = false; if (entry === local) paintPlane(entry); }   // 打ち切りの後に遅れて届いた
      // 端末内のページ（ファイル・フォルダー・変更・プラグイン・新しいタブ）は、中身を描き終えたと知らせるまで待つ。隔離の HTML・可視化は文書が届いたとき
      if (isolated(entry) && !entry.checkActivity && !entry.rereading && loadTicket?.local && loadTicket.targetId === entry.targetId) clearLoading();
  }
  function paintLocal() {
    const tab = current(), sessionId = session();
    if (!enabled) return;
    if (!explorer && chrome()?.workspace) explorer = createBrowserTree({ host:chrome().workspace, createFileTreePresentation:deps.createFileTreePresentation,
      mountFrame: deps.mountBrowserTreeFrame,
      open:(path, fresh) => navigate(fresh ? 'new' : 'navigate', { input:path }).catch(failed),
      menu:(item, x, y) => { const target = { sessionId:session(), page:{ path:item.id, kind:item.kind === 'directory' ? 'dir' : 'file' } };
        showMenu(x, y, [{ label:t('tabs:tree.new'), onClick:() => navigate('new', { input:item.id }).catch(failed) }, ...tabMenu(target)]); } });
    explorer?.show(tab, sessionId);
    // 映像の中のファイル・フォルダーのページは、映像の中のバーが受け持つ（HTML は中にバーを出せないので、ここに出す。P10）
    const updateShown = Boolean(tab?.local && tab.pending && !(tab.mode === 'chrome' && tab.page?.kind !== 'html'));
    setShownOnChange(updateBar, updateShown, { kind: 'fast' });
    pageStatus.updatePending(updateShown);
    paintFrameVisibility();
    // 映像を窓へ移した会話で、出す端末内のページが無くなった（最後のページを閉じた）: 映像を映し直すと窓から奪うので、パネルを閉じる
    if (!tab && heldInWindow(sessionId) && chrome()?.isOpen?.()) { local = null; chrome().close(); return; }
    if (!tab && !pagesFor(sessionId) && !windowsTbl?.has?.(sessionId)) {
      local = null; chrome()?.mountPage?.(pageHost); pageHost.setAttribute('aria-busy', 'false');
      pageStatus.updatePlane({ loading:false, failed:true, message:t('tabs:strip.remotePagesUnavailable') }); return;
    }
    if (!tab?.local) { local = null; chrome()?.mountPage?.(null); pageStatus.updatePlane({ loading:false, failed:false }); return; }
    let entry = frames.get(tab.targetId), began = false;   // began: この描き直しで読み直しを始めた（始めた待ちを下で下ろさない）
    // メインの会話が替わる・スレッドや子の会話を開く・閉じると、同じ枠でもコメントの束が替わる（変わったときだけ知らせる）
    if (entry && entry.sentScope !== commentScopeOf(entry.sessionId)) sendEnv(entry);
    if (!entry) {
      entry = ensureLocalFrame(tab, sessionId);
      if (!(loadTicket?.local && loadTicket.targetId === tab.targetId)) beginLoad({ targetId:tab.targetId, local:true });
    } else if ((!tab.pending && !sameDoc(entry.url, tab.url)) || entry.reload !== tab.reload) {
      const same = sameDoc(entry.url, tab.url);   // 題（?title）だけの違いは同じ文書（読み直しで位置を保つ）
      entry.url = tab.url; entry.reload = tab.reload; entry.failed = false; began = true;
      // 同じ文書のままの読み直しは中の文書に頼む（src の張り直しは # だけの違いを読み直さない・場所を保てない。指摘 2）。
      // 橋の無い出し方（?view=source の text/plain）は枠を直接読み直す
      const bridged = (() => { try { return new URL(entry.url).searchParams.get('view') !== 'source'; } catch { return false; } })();
      if (same && bridged && isolated(entry)) {
        if (entry.loaded !== true || entry.checkActivity) entry.rereadQueued = true;
        else if (entry.rereading && Date.now() - entry.rereadAt < 10_000) entry.rereadQueued = true;   // 読み直しの途中: 届いてから続けて 1 本送る（load の側）。10 秒たっても届かなければ失われたとみて送り直す
        else { entry.scrollSaved = null; reloadQueued(entry); }
        beginLoad({ targetId:tab.targetId, local:true });
      }
      // 端末内のページは枠を空にせず、中の文書が前の中身のまま読み直す（ページを描き終えるまでは次の描き直しで届く）
      else if (same && bridged) {
        beginLoad({ targetId:tab.targetId, local:true });
        if (entry.ready) { entry.done = false; pageCommand(entry, { type:'reread' }); } else entry.rereadWanted = true;   // 描き終えの知らせが来るまで待ち続ける（途中の描き直しで線を下ろさない）
      }
      else { entry.scrollSaved = null; entry.rereading = false; entry.rereadQueued = false; entry.checkActivity = false; entry.loaded = false; entry.ready = false; entry.done = false; entry.shown = false; loadFrame(entry, frameSource(tab)); beginLoad({ targetId:tab.targetId, local:true }); }
    }
    if (!began && loadTicket?.local && loadTicket.targetId === tab.targetId && settled(entry)) clearLoading();
    entry.frame.title = tabLabel(tab);
    entry.frame.hidden = tab.mode === 'chrome';
    if (tab.mode === 'chrome') { local = null; chrome()?.mountPage?.(null); }
    else { local = entry; chrome()?.mountPage?.(pageHost); }
    paintPlane(entry);
  }
  /** 隔離の origin のページ（HTML・可視化）。中に Pleiad のページアプリが無く、描き終えの知らせは来ない */
  const isolated = entry => ['html', 'viz'].includes(entry.tab.page?.kind);
  /** 待ちが終わっているか（隔離のページは文書が届いたとき、Pleiad のページは描き終え・失敗の知らせが来たとき） */
  const settled = entry => !!entry && (isolated(entry) ? entry.loaded === true && !entry.checkActivity && entry.rereading !== true : entry.done === true);
  /** 最初の読み込みの間の面（隔離のページは中を描けないので、枠の上へ 1 枚。読み直しは前の中身を残す）と、失敗の文 */
  function paintPlane(entry) {
    const waiting = loadShown && loadTicket?.local && loadTicket.targetId === entry.targetId;
    pageHost.setAttribute('aria-busy', waiting ? 'true' : 'false');
    pageStatus.updatePlane({ loading: waiting && isolated(entry) && entry.loaded !== true,
      failed: entry.failed === true && entry.tab.mode !== 'chrome' });
  }
  let pageEnv = null;
  /**
   * そのタブの会話のコメントの束の scope。束が見えている会話（メイン・作業のダイアログの子・開いているスレッドの bot の会話）だけ。
   * 呼び手が教えない（試験など）ときは、メインの会話だけ（scope は会話の ID）
   */
  const commentScopeOf = id => (deps.commentScope ? deps.commentScope(id) ?? null : id && id === currentSession() ? id : null);
  /** 端末内のページへ配色・言語と、コメントの道具を出してよいか・コメントの束（束の見えている会話のページだけ）を渡す */
  function sendEnv(entry) {
    const scope = commentScopeOf(entry.sessionId);
    entry.sentScope = scope;
    if (entry.host && scope) hostChannels.grant(entry.host, scope);
    entry.frame.contentWindow?.postMessage({ type:'pleiad:env', env:{ ...(pageEnv ?? {}), comments:Boolean(scope), ...(scope ? { commentScope:scope } : {}) } }, new URL(entry.url).origin);
  }
  function reloadQueued(entry) {
    entry.rereadQueued = false;
    entry.rereading = true;
    entry.rereadAt = Date.now();
    pageCommand(entry, { type:'reload' });
  }
  /** href は、外枠が知らせた中のページの URL（別ホスト。中の文書は直接見られない。触った印も外枠が送る） */
  function followLocal(entry, href = null) {
    const tab = entry.tab;
    sendEnv(entry);
    entry.frame.contentWindow?.postMessage({ type:'pleiad:page-activity-init', check:entry.checkActivity }, new URL(entry.url).origin);
    try {
      const win = entry.frame.contentWindow, at = new URL(href ?? win.location.href);
      if (at.origin !== pageOriginOf(entry)) return;
      const match = /^\/_pleiad\/s\/([^/]+)\/(file|dir|git|plugins|new|attachment)$/.exec(at.pathname);
      if (!match || decodeURIComponent(match[1]) !== entry.sessionId) return;
      if (entry.url !== at.href) {
        entry.url = tab.url = at.href; tab.page = { kind:match[2], path:at.searchParams.get('path') }; tab.touched = tab.dirty = false;
        paint();
      }
      if (entry.host) return;
      const touch = event => { pages.activity(tab, ['input', 'change'].includes(event.type)); explorer?.dismiss(); };
      for (const type of ['pointerdown', 'scroll', 'selectionchange', 'input', 'change']) win.document.addEventListener(type, touch, { capture:true, passive:true });
    } catch { /* Isolated pages report activity through their own bridge. */ }
  }
  /** ページの URL（/_pleiad/…）をその会話のページの origin へ写す。映像の中の移動を、リンクした端末内タブへ戻すときに使う */
  function mirrorUrl(raw, sessionId) {
    try {
      const at = new URL(raw);
      if (!/^\/_pleiad\/s\//.test(at.pathname)) return null;
      return new URL(at.pathname + at.search, hostPages.known(sessionId)).href;
    } catch { return null; }
  }
  /** 映像の中の移動（tab:info）で、リンクした端末内タブの題・戻る/進む・対象を追い直す（P4）。HTML は鍵からサーバーが元のファイルを引く */
  function syncLinkedPage(tab, event) {
    if (event.url) tab.chromeUrl = event.url;
    if (typeof event.title === 'string' && event.title) tab.title = event.title;
    if (typeof event.loading === 'boolean') tab.loading = event.loading;
    if (typeof event.canGoBack === 'boolean') tab.canGoBack = event.canGoBack;
    if (typeof event.canGoForward === 'boolean') tab.canGoForward = event.canGoForward;
    if (!('page' in event)) return;
    const page = event.page;
    if (page?.kind === 'html' && event.url) {
      void operations.resolvePage({ sessionId:tab.sessionId, url:event.url, tab:tab.targetId }).then(resolved => {
        if (resolved?.kind !== 'html' || tab.chromeId !== event.targetId) return;
        tab.page = { ...tab.page, kind:'html', path:resolved.path, ...(page.title ? { title:page.title } : {}) };
        tab.url = event.url;
        if (tab.history?.length) tab.history[tab.position] = { ...tab.history[tab.position], url:tab.url, path:resolved.path };
        paint();
      }).catch(() => {});
      return;
    }
    if (page?.kind === 'viz') tab.page = { ...tab.page, kind:'viz', vizHash:page.hash };
    else if (page) tab.page = { ...tab.page, ...page };
    else tab.page = { kind:'web' };   // 外の URL のタブ（page は空でなく 'web'。あちこちで tab.page.path などを読むので null にしない。指摘 5）
    const local = event.url && mirrorUrl(event.url, tab.sessionId);
    if (local && tab.mode === 'chrome' && local !== tab.url) {
      tab.url = local;
      if (tab.history?.length) tab.history[tab.position] = { ...tab.history[tab.position], url:tab.url };
    }
  }
  function pageCommand(entry, command) { entry.frame.contentWindow?.postMessage({ type:'pleiad:page-command', command }, new URL(entry.url).origin); }
  async function localRequest(event) {
    const entry = [...frames.values()].find(item => event.source === item.frame.contentWindow);
    if (!entry || event.origin !== (entry.shell ?? new URL(entry.url).origin)) return;
    if (entry.shell && await shellMessage(entry, event.data)) return;
    const own = event.origin === pageOriginOf(entry);
    // 中の橋は動的に読まれるので、load のときの pleiad:env を受け取れないことがある。聞けるようになってから頼みに来たら、今の内容で送り直す
    if (event.data?.type === 'pleiad:env-wanted') { sendEnv(entry); return; }
    if (event.data?.type === 'pleiad:page-state' && own) {
      // 端末内のページが描き始め・描き終え・失敗を知らせる（読み込み線と骨組みの出し入れ）
      const state = event.data.state;
      if (state === 'loading') { entry.ready = false; entry.done = false; if (entry === local && !(loadTicket?.local && loadTicket.targetId === entry.targetId)) beginLoad({ targetId:entry.targetId, local:true }); }
      else if (state === 'ready' || state === 'failed') {
        if (entry.tab.timing && entry.frame.contentWindow) {
          const timing = entry.tab.timing;
          delete entry.tab.timing;
          try { reportReturn(timing, entry.frame.contentWindow.performance, operations, state); }
          catch { /* A navigation can replace the document before the timing read. */ }
        }
        entry.ready = state === 'ready'; entry.done = true; entry.failed = false; entry.loaded = true; if (entry.ready) entry.shown = true;
        if (loadTicket?.local && loadTicket.targetId === entry.targetId) clearLoading();
        if (entry.ready && entry.rereadWanted) { entry.rereadWanted = false; entry.done = false; pageCommand(entry, { type:'reread' }); beginLoad({ targetId:entry.targetId, local:true }); }
        if (entry === local) paintPlane(entry);
      }
      return;
    }
    if (event.data?.type === 'pleiad:page-view' && own && entry.tab?.page?.kind === 'file') {
      // 中の画面（プレビューの見出し）が表示を切り替えた: タブの URL とアドレスバーを同じ表示にする
      pages.viewSeen(entry.tab, event.data.view);
      entry.url = entry.tab.url;
      return;
    }
    if (event.data?.type === 'pleiad:page-scroll') {
      // 隔離のページが読み直す直前の位置（LINK_BRIDGE）。この枠の持ち物として覚え、読み込み直したあと橋へ戻す。読み直しの間だけ受ける
      const { x, y } = event.data;
      if (entry.rereading === true && Number.isFinite(x) && Number.isFinite(y)) entry.scrollSaved = { x:Math.max(0, x), y:Math.max(0, y) };
      return;
    }
    if (event.data?.type === 'pleiad:page-activity' || event.data?.type === 'pleiad:page-idle') {
      if (event.data.type === 'pleiad:page-activity') { pages.activity(entry.tab, event.data.input === true); explorer?.dismiss(); }
      if (entry.checkActivity) {
        entry.checkActivity = false;
        if (entry.tab.touched) {
          entry.rereadQueued = false;
          entry.tab.pending = true;
          if (loadTicket?.local && loadTicket.targetId === entry.targetId) clearLoading();
          if (entry === local) paintLocal();
        } else reloadQueued(entry);
      }
      return;
    }
    if (event.data?.type === 'pleiad-preview-location' && typeof event.data.href === 'string') {
      // ページの中の移動の報告（LINK_BRIDGE）。アドレス・履歴・見張りを出している文書に追い直す（P3）
      let at;
      try { at = new URL(event.data.href); } catch { return; }
      if (at.origin !== event.origin) return;
      if (entry.resolvingUrl === at.href || entry.lastResolvedUrl === at.href) return;
      entry.resolvingUrl = at.href;
      entry.url = at.href; entry.pendingNav = null;
      const before = entry.tab.page?.path;
      const resolved = await operations.resolvePage({ sessionId:entry.sessionId, url:at.href, tab:entry.targetId }).catch(() => null);
      if (entry.resolvingUrl === at.href) entry.resolvingUrl = null;
      if (entry.url !== at.href) return;
      entry.lastResolvedUrl = at.href;
      // 別のファイルへ移った: 前のファイルのこのタブぶんの見張りを外す（ほかの画面・タブが見ている分は残る。指摘 3）
      const nextPath = resolved?.kind === 'html' ? resolved.path : null;
      if (before && (!nextPath || !samePath(before, nextPath))) {
        operations.watchPage({ sessionId:entry.sessionId, path:before, kind:'file', tab:entry.targetId }).catch(() => {});
      }
      pages.locate(entry.tab, { url:at.href, title:typeof event.data.title === 'string' ? event.data.title : null, resolved, sameDocument:event.data.replace === true });
      return;
    }
    if (event.data?.type === 'pleiad-preview-open-link' && typeof event.data.url === 'string') {
      // 隔離のページの中のリンク（LINK_BRIDGE から）。Pleiad のページはタブで開き、外の URL は新しい Chrome のタブ（画面の中）へ
      let link;
      try { link = new URL(event.data.url); } catch { return; }
      if (!/^https?:$/.test(link.protocol) || link.username || link.password) return;
      // 新しい窓・Ctrl/中クリックは新しいタブで開く。同じタブの移動は今のタブを差し替える（P5）
      if (await openInput(link.href, entry.sessionId, (event.data.newWindow === true || event.data.external === true) ? null : entry.tab).catch(() => null)) return;
      const result = await operations.navigate({ sessionId:entry.sessionId, action:'new', input:link.href }).catch(() => null);
      if (result?.targetId && entry.sessionId === session()) await pick(tabs().find(item => item.targetId === result.targetId) ?? { targetId:result.targetId });
      return;
    }
    if (!own || entry.sessionId !== session()) return;
    if (event.data?.type === 'pleiad:page-open' && event.data.sessionId === entry.sessionId) {
      if (entry !== local) return;
      const url = new URL(event.data.url, event.origin);
      if (url.origin !== event.origin) return;
      await openInput(url.href, entry.sessionId, event.data.newTab ? null : entry.tab); return;
    }
    if (!deps.onPageRequest) return;
    const request = pageRequestOf(event.data, entry.sessionId); if (!request) return;
    const reply = (ok, value) => { if (frames.has(entry.targetId) && request.requestId) entry.frame.contentWindow?.postMessage({ type:'pleiad:page-result', requestId:request.requestId, ok,
      ...(ok ? { result:value ?? null } : { error:String(value?.message ?? value ?? 'unavailable').slice(0, 200) }) }, event.origin); };
    try { reply(true, await deps.onPageRequest(framePoint(request, entry.frame.getBoundingClientRect()), { sessionId:entry.sessionId, targetId:entry.targetId, ...(entry.host ? { hostId:entry.host } : {}) })); }
    catch (error) { reply(false, error); }
  }
  function attach() {
    chrome()?.mountBrowserChrome?.(root);
    strip.relayout();
    // 「II あなたが操作中 [AI に戻す]」はアドレスバーのすぐ下の 1 行（承認済み 2026-11-08）。
    // 一覧（.bu-overview）の後に置くので、PC の出る場所は今のまま（一覧を開いている間は一覧の下）
    if (badge && badge.element.parentElement !== root) overview.after(badge.element);
    paint();
  }
  async function reissueSession(id) {
    if (!pendingReissue.has(id) || (deps.canReissueSession && !deps.canReissueSession(id))) return;
    pendingReissue.delete(id);
    const list = pages.list(id).filter(tab => tab.local && ['file', 'dir', 'html', 'attachment', 'viz'].includes(tab.page?.kind));
    if (!list.length) return;
    if (!deps.sessionWatchOwnedByConversation) await operations.watchSession({ sessionId:id }).catch(() => {});
    if (lifetime.signal.aborted) return;
    for (const tab of list) pages.reissue(tab).catch(failed);
  }
  /** ファイルのページの頼み。worktree（requestId がある）は結果をページへ返す。メニューの位置はページの点から映像の上の点へ直す */
  async function pageRequest({ sessionId, targetId, request }) {
    // 端末経由でもページの頼みは未信頼: iframe の message と同じ検査（種別・形・長さ・送信元の会話）を通す
    const checked = pageRequestOf({ type:'pleiad:page-request', request }, sessionId);
    if (!checked || !deps.onPageRequest) return;
    request = checked;
    const reply = (ok, value) => operations.pageResult({ sessionId, targetId, requestId:request.requestId, ok,
      ...(ok ? { result:value ?? null } : { error:String(value?.message ?? value ?? 'unavailable').slice(0, 200) }) }).catch(() => {});
    try {
      const point = request.type === 'file-menu' && chrome()?.tabId === targetId ? chrome()?.toScreen?.({ x:request.x, y:request.y }) : null;
      const result = await deps.onPageRequest(point ? { ...request, x:point.x, y:point.y } : request, { sessionId, targetId });
      if (request.requestId) reply(true, result);
    } catch (error) { if (request.requestId) reply(false, error); }
  }
  return {
    root, tabs:strip, address, navigate, downloads,
    /** 読み込み線の遅延・失敗のタイマーを止める（試験が後片付けのあとにタイマーが走らないように） */
    dispose() {
      lifetime.abort();
      enabled = false;
      pendingReissue.clear();
      for (const unsubscribe of unsubscribers.splice(0)) unsubscribe();
      clearTimeout(loadShowTimer); clearTimeout(loadCutTimer); loadTicket = null;
      for (const id of pages.sessionIds()) for (const tab of pages.list(id)) pages.close(tab);
      for (const entry of frames.values()) entry.frame.remove();
      frames.clear();
      closeOverview();
      downloads.dispose();
      explorer?.dispose();
      badge?.destroy();
      address.destroy();
      pageStatus.dispose();
      relay?.dispose();
      panelWindows.dispose();
      strip.destroy();
      root.remove();
      style?.remove();
      if (style) document.body.classList.remove('browser-unify');
    },
    /** その会話のタブ（web/file-preview.mjs の configureBrowserUnify。同じファイルのタブを使い回す） */
    tabsOf:allTabs,
    /** AI のブラウザーの映像を OS の窓のタブへ中継する口（PC 版だけ。無ければ null）。web/ui/side-tools/panel.mjs が WS の映像を先に渡す */
    get chromeRelay() { return relay; },
    /** 使い回したタブへ今回の可視化の記録を付ける（web/page-tabs.mjs の markViz） */
    markViz:(tab, viz) => pages.markViz?.(tab, viz),
    /** 利用者のページタブを開く（ファイルのリンク・可視化） */
    async openTab(input, stillCurrent = () => true, anchor = null) {
      const { sessionId, url, ...request } = input;
      const usable = () => !lifetime.signal.aborted && stillCurrent();
      if (!usable()) return null;
      // 欄が映している会話と違う会話のタブ（チャンネルのスレッドの可視化は bot の会話に作る）は、欄をその会話に向けて開いてから選ぶ（openEntry と同じ）
      const view = sessionId === session() ? {} : { target:sessionId };
      let tab;
      if (request.kind || request.path || request.vizHash) {
        tab = await pages.open({ sessionId, ...request, kind:request.kind === 'directory' ? 'dir' : request.kind ?? 'file' });
        if (usable() && aim(sessionId)) await pick(tab);
      } else { aim(sessionId); tab = await openInput(url, sessionId); }
      if (!usable()) return tab;
      if (!tab) {
        const result = await operations.navigate({ sessionId, action:'new', input:url });
        if (usable() && sessionId === session() && result?.targetId) await pick(tabs().find(item => item.targetId === result.targetId) ?? { targetId:result.targetId });
        tab = result;
      }
      if (usable() && sessionId === session()) chrome()?.open?.(anchor, view); return tab;
    },
    /**
     * 利用者のページを、右パネルを開かずにプレビューの窓（OS の窓。PC 版）で開く（タイムラインの縮み絵・パスのリンク）。
     * 窓の中身は右パネルと同じ読み取り専用ページ（共通の Preview）。開けない（ブラウザー版・電話の幅・窓が断った）ときは false を返し、
     * 呼び手が今までの開き方へ戻す。pinned: false はピンの無い窓（1 枚だけ使い回す）、true はピン付き
     */
    async openWindow(input, { pinned = true } = {}) {
      if (lifetime.signal.aborted || !panelWindows.desktop()) return false;
      const { sessionId, ...request } = input;
      // ページはサーバーが決める（右パネルのタブと同じ pages.open）。窓へ渡すとパネルの列から外れる（release）。開けなかったら列にも残さない
      const tab = await pages.open({ sessionId, ...request, kind:request.kind === 'directory' ? 'dir' : request.kind ?? 'file' });
      if (!tab) return false;
      const opened = await panelWindows.openTabs([tab], null, { pinned }).catch(() => false);
      if (!opened) await navigate('close', { targetId:tab.targetId, sessionId:tab.sessionId }).catch(() => {});
      return opened;
    },
    display,
    /** 開いているタブを選んで右の欄に映す（別の会話のタブなら、欄をその会話に向けて開く） */
    async focusTab(tab, sessionId) {
      const view = sessionId === session() ? {} : { target:sessionId };
      if (!aim(sessionId)) return;
      await pick(tab); chrome()?.open?.(null, view);
      // 会話のリンクで開いているファイルをもう一度開いたときも、アドレスバーと同じに読み直す（入力のあるタブだけ「更新を表示」）
      if (tab?.local && tab.page && tab.page.kind !== 'viz') { pages.refresh(tab); refreshNewTabs(sessionId); }
    },
    /**
     * 欄の入口（地球ボタン・スマホの [N]。docs/specs/web.md）。
     * 操作中・依頼待ち・あなたが操作中なら Chrome のタブ（映像・既定はエージェントを追う。人の持つタブがあればそちら）。
     * それ以外は会話で最後に見た方を開く。タブが無ければ空の新しいタブ。開いている間の状態変化では切り替えない（ここは閉じているときだけ呼ばれる）
     */
    async openEntry(sessionId, anchor = null, stillCurrent = () => true) {
      // 映像を窓へ移した会話で、右パネルに出す端末内のページが無い: 右パネルが映像を開き直す（窓のタブは外れる。移動）
      if (heldInWindow(sessionId) && !pages.list(sessionId).length) relayOf(sessionId).drop(sessionId);
      const list = allTabs(sessionId), same = sessionId === session();
      const held = list.find(item => holderOf(sessionId, item.chromeId ?? item.targetId).holder === 'human');
      const row = deps.controlStore?.get?.(sessionId) ?? {};
      const open = () => {
        if (!lifetime.signal.aborted && stillCurrent()) chrome()?.open?.(anchor, same ? {} : { target:sessionId });
      };
      // 人の持つタブ（あなたが操作中）→ そのタブを映す
      if (held) {
        if (same) await pick(held);
        else {
          const pin = { windowId:held.windowId ?? null, tabId:held.chromeId ?? held.targetId };
          try { await (chrome()?.pinTab ? chrome().pinTab(sessionId, pin) : operations.pinWindow({ sessionId, ...pin })); }
          catch (error) { pinFailed(error); }
        }
        open(); return;
      }
      // エージェントが操作中・依頼待ち・（PC/端末の）引き継ぎ中 → Chrome のタブを開いて追う（固定は解かない。会話の watch が持つ既定）
      if (row.state === 'running' || row.state === 'paused' || deps.waiting?.(sessionId) === true || windowsTbl?.operating?.(sessionId)) {
        if (same) { activeTabs.delete(sessionId); chrome()?.cancelTabPin?.(); }
        open(); return;
      }
      // それ以外は最後に見た方
      const tab = same ? current() : list.find(item => item.targetId === activeOf(sessionId)?.targetId) ?? list.find(item => item.targetId === chrome()?.tabId) ?? list[0] ?? null;
      if (tab) {
        if (same) await pick(tab);
        else if (tab.local) { if (aim(sessionId)) await pick(tab); }
        else {
          const pin = { windowId:tab.windowId ?? null, tabId:tab.chromeId ?? tab.targetId };
          try { await (chrome()?.pinTab ? chrome().pinTab(sessionId, pin) : operations.pinWindow({ sessionId, ...pin })); }
          catch (error) { pinFailed(error); }
        }
        open(); return;
      }
      // ページを開けないホストの会話では、欄を開くだけでは Chrome の窓を作らない（案内は paintLocal が出す）。
      // 窓のある会話は上の分岐（人のタブ・操作中・既存のタブ）で映すので、ここへ来るのは窓の無い会話だけ
      if (pagesFor(sessionId)) {
        if (same) await openInput(null, sessionId);
        else await operations.navigate({ sessionId, action:'new' }).catch(failed);
      }
      open();
    },
    /** 見ている会話が替わった。欄を開いたままタブの無い会話へ移ったときだけ、空のタブを作る（docs/specs/web.md） */
    receivePageMessage(event) { localRequest(event).catch(failed); },
    sessionChanged(id) {
      if (!enabled || typeof id !== 'string' || !id) return;
      touchSession(id);
      void reissueSession(id);
      if (!pagesFor(id)) for (const tab of [...pages.list(id)]) if (tab.local) pages.close(tab);
      const needTab = () => pagesFor(id) && chrome()?.isOpen?.() === true && !allTabs(id).length && !windowsTbl?.has?.(id);
      // watchSession の返事を待ってからもう一度確かめる（先に tab:info の棚が届くことがある）
      const follow = needTab();
      // 別の会話を見ている間・つなぎが切れている間に変わったファイルは、戻って見たときに追いつく（入力のあるタブは「更新を表示」）
      const catchUp = pages.list(id).some(tab => tab.local && ['file', 'dir', 'html', 'attachment'].includes(tab.page?.kind));
      if (follow || catchUp) {
        const ready = deps.sessionWatchOwnedByConversation ? Promise.resolve() : operations.watchSession({ sessionId:id }).catch(() => {});
        void ready.then(() => {
          if (lifetime.signal.aborted || currentSession() !== id) return;
          if (follow && needTab()) void openInput(null, id).catch(() => {});
          if (catchUp) pages.catchUp(id);
        });
      }
      paint();
    },
    /** 会話の一覧（上の列の題・子の窓）が変わった。描き直す */
    conversationsChanged() { if (enabled) paint(); else relay?.syncWindows(); },
    reissueSession,
    /** タブの列のタブを一瞬光らせる（もう開いていたファイル） */
    flashTab(tab, sessionId) {
      if (sessionId !== session()) return;
      const item = [...strip.root.querySelectorAll('.bu-tab')].find(node => node.dataset.target === tab?.targetId && !node.classList.contains('bu-ghost'));
      if (!item) return;
      strip.reveal(tab.targetId);
      item.classList.remove('bu-flash'); void item.offsetWidth; item.classList.add('bu-flash');
      item.addEventListener('animationend', () => item.classList.remove('bu-flash'), { once:true });
      setTimeout(() => item.classList.remove('bu-flash'), 1200);
    },
    capsChanged(caps) {
      if (!caps?.browserUnify) return;
      pagePort = caps.browserUnify.pages ?? pagePort;
      isolatedPort = caps.browserUnify.isolated ?? isolatedPort;
      if (!enabled) {
        enabled = true; style = document.createElement('style'); style.dataset.browserUnify = ''; style.textContent = css; document.head.append(style); document.body.classList.add('browser-unify');
        // 札は止める・任せるだけ（映像に触れるだけでは引き継がない）
        badge = createControlBadge({ mountContent:deps.mountBrowserControlBadge,
          onResume:() => operations.resume({ sessionId:session() }).catch(failed), onTakeOver:takeOver });
        // AI のタブの映像は引き継ぐまで見るだけ。触れたら [引き継ぐ] を強調する
        chrome()?.useInput?.({ phone:() => phone(), showMenu, viewOnly:() => control().viewOnly, onBlocked:() => badge?.nudge(), onRefused:tabId => refusedViewOnly(tabId ?? undefined) });
        listen(chrome()?.onOpenChange(attach));
        // 開いたら中へフォーカスを移す: 新しいタブならアドレスバー、ほかは今のタブ。
        // 開いたまま映す会話を替えたとき（show の呼び直し）は動かさない。スマホはキーボードを出さないよう、パネルのまま
        let wasOpen = false;
        listen(chrome()?.onOpenChange(open => {
          const opened = open && !wasOpen; wasOpen = !!open;
          if (!opened || phone()) return;
          // 開いた直後の知らせ（onTargetChange → attach）が列を置き直すと、移したフォーカスが外れる。次のコマで移す
          const inside = () => {
            if (lifetime.signal.aborted || chrome()?.isOpen?.() === false) return;
            const tab = current();
            if (!tab || tab.page?.kind === 'new') address.edit(); else strip.focusCurrent();
          };
          const view = deps.preview?.element?.ownerDocument?.defaultView ?? globalThis;
          if (view.requestAnimationFrame) view.requestAnimationFrame(inside); else inside();
        }));
        listen(chrome()?.onTargetChange(attach));
        listen(chrome()?.onTabChange?.(event => {
          // つなぎ直し（サーバーの入れ替え）で、ファイル・フォルダー・HTML・可視化のページの見張りと鍵を取り直す（P6）。
          // 先に watchSession を送り直す（こちらの接続が見ている会話と分かってから pageOpen を投げる。貼り直したばかりの線では登録がまだ無い）
          if (event?.type === 'reconnected') void (async () => {
            for (const id of pages.sessionIds()) pendingReissue.add(id);
            for (const id of [...pendingReissue]) await reissueSession(id);
          })();
          // 読み込み線: 選んだタブの最初のフレームが届いたら下ろす（映像の状態が先に替わっても、絵が古いまま線を下ろさない）
          if (event?.type === 'state' && loadTicket?.follow && loadTicket.sessionId === session()) {
            // 追っている途中で AI が別のタブへ移ったら、待つ絵をそのタブへ替える
            const moved = chrome()?.screencastState?.agentTabId;
            if (moved != null) loadTicket.chrome = moved;
          }
          if (event?.type === 'frame' && loadTicket && !loadTicket.local) {
            if (loadTicket.sessionId === session() && event.tabId === loadTicket.chrome) clearLoading();
          }
          if (event?.type === 'pin-failed' && loadTicket && (!event.sessionId || event.sessionId === loadTicket.sessionId)
            && (!event.tabId || event.tabId === loadTicket.chrome || loadTicket.follow)) clearLoading();
          const chosen = activeOf(session());
          if (!current()?.local && (event?.type === 'state' || event?.type === 'reconnected'
            || (event?.type === 'pin-failed' && chosen?.targetId === event.tabId
              && (!event.sessionId || event.sessionId === chosen.sessionId)))) activeTabs.delete(session());
          paint();
        }));
        listen(deps.controlStore?.onChange?.(id => { if (id === session() || convIds().has(id)) paint(); }));
        phoneQuery.addEventListener?.('change', () => { paintControl(); paintLocal(); downloads.paint(); }, { signal:lifetime.signal });
        window.addEventListener('message', event => { localRequest(event).catch(failed); }, { signal:lifetime.signal });
        document.dispatchEvent(new CustomEvent('pleiad-browser-availability'));
      }
      attach(); if (!deps.sessionWatchOwnedByConversation && currentSession()) operations.watchSession({ sessionId:currentSession() }).catch(failed);
    },
    /** 配色が変わった（端末内のページにも渡す） */
    envChanged(env) { pageEnv = env; for (const entry of frames.values()) sendEnv(entry); },
    onEvent(event) {
      if (['page:moved', 'page:changed'].includes(event.type)) {
        // 端末内のページ: ページの port が替わったことを openInput が知るように持ち、隔離の origin の URL はページの一覧が張り直す。
        // Chrome のタブは本体（relay.migratePageTabs）が付け替え、tab:info が届いて列が直る
        if (event.type === 'page:moved') { pagePort = event.ports?.pages ?? pagePort; isolatedPort = event.ports?.isolated ?? isolatedPort; }
        pages.event(event); return;
      }
      if (event.type === 'tab:info') {
        touchSession(event.sessionId);
        holderStore.event(event);   // 棚と持ち手を揃える（消えたタブ・張り替えでは持ち手も捨てる）
        let list = rows.get(event.sessionId) ?? [];
        // 見始めた・つなぎ直した: ダウンロードの一覧も忘れる（あれば、すぐ後に 'tab:downloads' が届く）
        if (event.reset) downloads.forget(event.sessionId);
        if (event.reset) list = event.tabs ?? [];
        else if (event.removed) { for (const tab of pages.list(event.sessionId)) if (tab.chromeId === event.targetId) { delete tab.chromeId; tab.mode = 'page'; } list = list.filter(tab => tab.targetId !== event.targetId); }
        else { const at = list.findIndex(tab => tab.targetId === event.targetId); list = [...list]; if (at < 0) list.push(event); else list[at] = event; }
        rows.set(event.sessionId, list);
        // 映像の中の移動を、リンクした端末内タブへ追い直す（P4）
        for (const info of event.reset ? (event.tabs ?? []) : [event]) {
          if (info.removed) continue;
          for (const tab of pages.list(event.sessionId)) if (tab.chromeId === info.targetId) syncLinkedPage(tab, info);
        }
        if (event.sessionId === session() || convIds().has(event.sessionId)) paint();
      } else if (event.type === 'tab:holder') {
        holderStore.event(event);
        if (event.sessionId === session() || convIds().has(event.sessionId)) paint();
      } else if (event.type === 'tab:downloads') {
        downloads.set(event.sessionId, event.downloads);
        if (event.sessionId === session()) downloads.paint();
      } else if (event.type === 'tab:page-request') pageRequest(event);
    },
  };
}
