import { createPortal, flushSync } from 'react-dom';
import { PhoneInputSheet, type PhoneInputSheetProps } from './PhoneInputSheet';
import { ChromeSurface, type ChromeSurfaceProps } from './ChromeSurface';
import { DownloadRows, type DownloadRowsProps } from './DownloadRows';
import { BrowserOverview, type BrowserOverviewProps } from './BrowserOverview';
import { BrowserTab, type BrowserTabProps } from './BrowserTab';
import { BrowserControlBadge, type BrowserControlBadgeProps } from './BrowserControlBadge';
import { ChromeProfilePill, type ChromeProfilePillProps } from './ChromeProfilePill';
import { ChromeControlBanner, ChromeTapRings, type ChromeControlBannerProps, type ChromeTapRingsProps } from './ChromeControlFeedback';
import { mountContent, type CreateRoot } from './mountContent';
import { mountBrowserTreeFrame } from './BrowserTreeFrame';
import { AddressSuggestions, type AddressSuggestionsProps } from './AddressSuggestions';
import { AddressLocation, type AddressLocationProps } from './AddressLocation';
import { mountBrowserPageStatus } from './BrowserPageStatus';
import { mountAddressToolbar } from './AddressToolbar';

function createBrowserTabPresentation(createRoot: CreateRoot) {
  let root: ReturnType<CreateRoot> | undefined;
  return {
    render(entries: { el: HTMLElement; props: BrowserTabProps; key: number }[]) {
      if (!root && entries.length === 0) return;
      const view = root ??= createRoot(document.createDocumentFragment());
      flushSync(() => view.render(entries.map(({ el, props, key }) => createPortal(<BrowserTab {...props} />, el, key))));
    },
    dispose() { root?.unmount(); root = undefined; },
  };
}

export function createBrowserViews(createRoot: CreateRoot) {
  return {
    mountBrowserPageStatus: (options: Parameters<typeof mountBrowserPageStatus>[1]) => mountBrowserPageStatus(createRoot, options),
    mountAddressToolbar: (container: HTMLElement) => mountAddressToolbar(createRoot, container),
    mountAddressSuggestions: (container: HTMLElement, props: AddressSuggestionsProps) =>
      mountContent(createRoot, container, AddressSuggestions, props, true),
    mountAddressLocation: (container: HTMLElement, props: AddressLocationProps) =>
      mountContent(createRoot, container, AddressLocation, props, true),
    mountBrowserTreeFrame: (container: HTMLElement, props: Parameters<typeof mountBrowserTreeFrame>[2]) =>
      mountBrowserTreeFrame(createRoot, container, props),
    mountPhoneInputSheet: (container: HTMLElement, props: PhoneInputSheetProps) =>
      mountContent(createRoot, container, PhoneInputSheet, props, true),
    mountChromeSurface: (container: HTMLElement, props: ChromeSurfaceProps) =>
      mountContent(createRoot, container, ChromeSurface, props, true),
    mountChromeProfilePill: (container: HTMLElement, props: ChromeProfilePillProps) =>
      mountContent(createRoot, container, ChromeProfilePill, props),
    mountDownloadRows: (container: HTMLElement, props: DownloadRowsProps) =>
      mountContent(createRoot, container, DownloadRows, props, true),
    mountBrowserOverview: (container: HTMLElement, props: BrowserOverviewProps) =>
      mountContent(createRoot, container, BrowserOverview, props, true),
    mountBrowserControlBadge: (container: HTMLElement, props: BrowserControlBadgeProps) =>
      mountContent(createRoot, container, BrowserControlBadge, props, true),
    mountChromeControlBanner: (container: HTMLElement, props: ChromeControlBannerProps) =>
      mountContent(createRoot, container, ChromeControlBanner, props),
    mountChromeTapRings: (container: HTMLElement, props: ChromeTapRingsProps) =>
      mountContent(createRoot, container, ChromeTapRings, props),
    createBrowserTabPresentation: () => createBrowserTabPresentation(createRoot),
  };
}
