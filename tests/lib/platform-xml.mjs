import { JSDOM } from 'jsdom';

export function xml(text) {
  return new JSDOM(text, { contentType: 'application/xml' }).window.document;
}

export function plist(text, key) {
  const value = [...xml(text).querySelectorAll('plist > dict > key')].find(k => k.textContent === key)?.nextElementSibling;
  return value?.localName === 'true' || value?.textContent;
}

export function androidStrings(text) {
  return Object.fromEntries([...xml(text).querySelectorAll('resources > string')].map(node => [node.getAttribute('name'), node.textContent]));
}
