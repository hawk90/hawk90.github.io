/**
 * Small read/edit helpers over one DOM tree (domhandler nodes), shared by the
 * build-time CSP hashing and the audit scripts.
 *
 * HTML goes through parse5, which builds the tree a browser would; SVG and
 * other XML go through htmlparser2 in xmlMode, which keeps name case.
 */
import { is, selectAll, selectOne } from 'css-select';
import { DomUtils, parseDocument } from 'htmlparser2';
import { parse, serialize } from 'parse5';
import { adapter as treeAdapter } from 'parse5-htmlparser2-tree-adapter';

/** @param {string} html */
export const parseHtml = (html) => parse(html, { treeAdapter });

/** @param {string} source */
export const parseXml = (source) => parseDocument(source, { xmlMode: true });

/** Elements under `root` that match, in document order. Pass `{ xmlMode: true }` for parseXml trees. */
export const $$ = (selector, root, options) => selectAll(selector, root, options);

/** First match under `root`, or null. */
export const $ = (selector, root, options) => selectOne(selector, root, options);

export const matches = (element, selector) => is(element, selector);

/** `element` itself or its nearest ancestor that matches, or null. */
export function closest(element, selector) {
  for (let node = element; node; node = node.parent) {
    if (node.attribs && is(node, selector)) return node;
  }
  return null;
}

/** Siblings that come after `element` in its parent. */
export const siblingsAfter = (element) =>
  element.parent.children.slice(element.parent.children.indexOf(element) + 1);

/** Text of a node and its descendants (comments excluded, script bodies included). */
export const textOf = (node) => (node ? DomUtils.textContent(node) : '');

export const innerHtml = (element) => serialize(element, { treeAdapter });

export const remove = (node) => DomUtils.removeElement(node);
