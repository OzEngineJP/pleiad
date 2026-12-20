import { createRoot } from 'react-dom/client';
import { registerCodeCopy } from '../history/CodeCopy';
import { registerMessageRefs } from '../history/MessageRefs';
import { mount } from '../read-only-pages/entry';

/** @param {HTMLElement} container */
export function mountReadOnlyPage(container) {
  registerCodeCopy(createRoot);
  registerMessageRefs(createRoot);
  return mount(container, createRoot);
}
