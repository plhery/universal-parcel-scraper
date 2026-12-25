/**
 * Records which values of a carrier's reply the code that reads it looked at, so that the rest can be listed.
 *
 * JSON: `JSON.parse`, `Response.json` and `structuredClone` hand out proxies over the parsed tree, and each value
 * remembers whether adapter code asked for its key. Markup: the text nodes cheerio builds remember it too. A reply
 * read as plain text, by a pattern over the whole of it, is not covered.
 *
 * Reads by a test file don't count, nor does a test runner comparing two values. A value taken only in passing, by a
 * spread, `Object.entries` or the text of a whole block, counts as `copied`: the code had it and may not know it.
 */
import { Text, type ChildNode, type Element, type ParentNode } from 'domhandler';
import { adapter } from 'parse5-htmlparser2-tree-adapter';
import { load } from '../../core/transport/html.js';

export type Look = 'read' | 'copied';
/** One value of a reply by its path, over every reply of the run that filled it. */
export interface Value {
  /** Replies' places that fill it. */
  filled: number;
  look: Look | null;
  sample: string;
  /** For markup, the text before the value, which is mostly its label. */
  label?: string;
  /** Another path that code read holds the same text wherever this one is filled. */
  twin?: string | undefined;
}
export type Values = Record<string, Value>;
export interface Seen { json: Values; markup: Values }

type Tree = Record<string, unknown>;
type Reader = 'code' | 'test' | null;

const RAW = Symbol('raw');
const TEXT = Symbol('text');
const LOOK = Symbol('look');
const FROM = Symbol('from');
const SELF = import.meta.filename;
const FRAMES = 14;

interface Root { tree: object; code: boolean }
interface TrackedText extends Text { [TEXT]: string; [LOOK]?: Look; [FROM]?: TrackedText }

const roots = new Set<Root>();
let texts: TrackedText[] = [];
/** What code asked each object of a reply for, by key. */
let looks = new WeakMap<object, Map<string, Look>>();
const proxies = new WeakMap<object, object>();
const rootOf = new WeakMap<object, Root>();
let listed: { target: object; key: PropertyKey | null } | null = null;
/** The text nodes a cheerio `text()` under way has read, which are marked once it is known how many there were. */
let block: Set<TrackedText> | null = null;
let clonedFrom: TrackedText | undefined;
/** Whether parse5 is adding to a text, which it puts together word by word: no code looks at it then, and a stack for each word is slow. */
let building = false;
/** domhandler clones a node by reading its text just before it builds the copy. */
const noteClone = (node: TrackedText) => { clonedFrom = node; };

/** The files of the code that called, nearest first, without this one and the runtime's own. */
function callers(): string[] {
  const { stackTraceLimit } = Error;
  const printed = Object.getOwnPropertyDescriptor(Error, 'prepareStackTrace');
  try {
    Error.stackTraceLimit = FRAMES;
    Error.prepareStackTrace = (_, sites) => sites.map((site) => site.getFileName() ?? '');
    const files = new Error().stack as unknown;
    // The runtime prints a stack its own way while it is printing one, as when the runner parses a source map for it.
    if (!Array.isArray(files)) return [];
    return (files as string[]).map((file) => file.replace(/^file:\/\//, '')).filter((file) => file && !file.startsWith('node:') && file !== SELF);
  } finally {
    if (printed) Object.defineProperty(Error, 'prepareStackTrace', printed);
    else Reflect.deleteProperty(Error, 'prepareStackTrace');
    Error.stackTraceLimit = stackTraceLimit;
  }
}
const isTest = (file: string) => /\.test\.ts(?:\?|$)|\/testing\//.test(file);
const isRunner = (file: string) => /\/node_modules\/(?:@?vitest|chai|tinyspy|expect)\b/.test(file);

function reader(): Reader {
  const file = callers().find((name) => isRunner(name) || !name.includes('/node_modules/'));
  return !file || isRunner(file) ? null : isTest(file) ? 'test' : 'code';
}

const isTree = (value: unknown): value is Tree => typeof value === 'object' && value !== null
  && (Array.isArray(value) || Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);

/** The object behind a proxy, or the value itself. */
const raw = <T>(value: T): T => typeof value === 'object' && value !== null ? (value as { [RAW]?: T })[RAW] ?? value : value;

/** A value without proxies: the tree behind one, or a copy of the containers that hold some. */
function plain<T>(value: T, depth = 0): T {
  const tree = raw(value);
  if (depth > 40 || !isTree(tree)) return tree;
  if (Array.isArray(tree)) {
    const items = (tree as unknown[]).map((item) => plain(item, depth + 1));
    return items.some((item, at) => item !== (tree as unknown[])[at]) ? items as T : tree;
  }
  const entries = Object.entries(tree).map(([key, item]) => [key, plain(item, depth + 1), item] as const);
  return entries.some(([, item, held]) => item !== held) ? Object.fromEntries(entries) as T : tree;
}

function mark(target: object, key: string, look: Look): void {
  let keys = looks.get(target);
  if (!keys) looks.set(target, keys = new Map<string, Look>());
  if (keys.get(key) === 'read' || keys.get(key) === look) return;
  // Only a first look needs to know who is looking.
  if (reader() !== 'code') return;
  keys.set(key, look);
  const root = rootOf.get(target);
  if (!root) return;
  root.code = true;
  // A reply an earlier file of this worker parsed counts for each file that reads it.
  roots.add(root);
}

const handler: ProxyHandler<object> = {
  get(target, key, receiver) {
    if (key === RAW) return target;
    const value: unknown = Reflect.get(target, key, receiver);
    if (typeof key === 'symbol' || typeof value === 'function' || !Object.hasOwn(target, key) || (Array.isArray(target) && key === 'length')) return value;
    const copied = listed?.target === target && listed.key === key;
    if (copied) listed!.key = null;
    mark(target, key, copied ? 'copied' : 'read');
    if (typeof value !== 'object' || value === null) return value;
    // A frozen object has to hand out the very value it holds.
    const held = Reflect.getOwnPropertyDescriptor(target, key);
    return held && !held.configurable && !held.writable ? value : proxied(value, rootOf.get(target)!);
  },
  // A spread, Object.entries and Object.values list the keys, then ask for each key's descriptor just before its value.
  ownKeys(target) { listed = { target, key: null }; return Reflect.ownKeys(target); },
  getOwnPropertyDescriptor(target, key) {
    if (listed?.target === target) listed.key = key;
    return Reflect.getOwnPropertyDescriptor(target, key);
  },
};

function proxied(value: object, root: Root): object {
  if (!isTree(value) || raw(value as { [RAW]?: object }) !== value) return value;
  let proxy = proxies.get(value);
  if (!proxy) {
    proxies.set(value, proxy = new Proxy(value, handler));
    rootOf.set(value, root);
  }
  return proxy;
}

/** A reply's tree, watched. */
export function watched<T>(value: T): T {
  if (!isTree(value)) return value;
  const root: Root = { tree: value, code: false };
  roots.add(root);
  return proxied(value, root) as T;
}

/** Whether what is being parsed is a carrier's or a provider's reply, not the package's own data, as its sample numbers are. */
function isReply(): boolean {
  const files = callers();
  return !/\/(?:places|generated|scripts|facade|server|cli|core\/testing)\//.test(files[0] ?? '') && files.some((file) => /\/(?:carriers|providers)\//.test(file));
}

/** Text whose reading says nothing: the page's frame, its code and its controls. */
const FRAME = new Set(['script', 'style', 'noscript', 'template', 'head', 'title', 'nav', 'header', 'footer', 'button', 'select', 'option', 'label', 'form', 'svg', 'iframe']);

function markText(node: TrackedText, look: Look): void {
  for (let at: TrackedText | undefined = node; at; at = at[FROM]) if (at[LOOK] !== 'read') at[LOOK] = look;
}

let installed = false;
/** Watches every reply parsed from here on. */
export function watchReplies(): void {
  if (installed) return;
  installed = true;
  const { parse, stringify } = JSON;
  JSON.parse = (text: string, reviver?: (this: unknown, key: string, value: unknown) => unknown): unknown => {
    const value: unknown = parse(text, reviver);
    return isTree(value) && isReply() ? watched(value) : value;
  };
  JSON.stringify = ((value: unknown, ...rest: []) => stringify(plain(value), ...rest)) as typeof JSON.stringify;
  const clone: (value: unknown, options?: StructuredSerializeOptions) => unknown = globalThis.structuredClone;
  globalThis.structuredClone = ((value: unknown, options?: StructuredSerializeOptions) => {
    const copy = clone(plain(value), options);
    return isTree(copy) && isReply() ? watched(copy) : copy;
  });
  const json = Object.getOwnPropertyDescriptor(Response.prototype, 'json')!.value as (this: Response) => Promise<unknown>;
  Response.prototype.json = async function () { return watched(plain(await json.call(this))); };

  const parse5 = { ...adapter };
  const unwatched = (insert: () => void): void => {
    building = true;
    try {
      insert();
    } finally {
      building = false;
    }
  };
  adapter.insertText = (...input) => unwatched(() => parse5.insertText(...input));
  adapter.insertTextBefore = (...input) => unwatched(() => parse5.insertTextBefore(...input));
  Object.defineProperty(Text.prototype, 'data', {
    configurable: true,
    get(this: TrackedText) {
      if (!building && this[LOOK] !== 'read' && this[TEXT].trim()) {
        const near = callers();
        if (/domhandler/.test(near[0] ?? '')) noteClone(this);
        else if (block) block.add(this);
        else {
          const by = near.find((name) => isRunner(name) || !name.includes('/node_modules/'));
          if (by && !isRunner(by) && !isTest(by)) markText(this, near.some((name) => name.includes('dom-serializer')) ? 'copied' : 'read');
        }
      }
      return this[TEXT];
    },
    set(this: TrackedText, value: string) {
      if (this[TEXT] === undefined) {
        texts.push(this);
        if (clonedFrom) this[FROM] = clonedFrom;
      }
      // An XML text with an entity comes in pieces, each added to the one before: that read is no clone's either.
      clonedFrom = undefined;
      this[TEXT] = value;
    },
  });
  const shared = Object.getPrototypeOf(load('').prototype as object) as { text: (this: unknown, ...value: unknown[]) => unknown };
  const { text } = shared;
  shared.text = function (this: unknown, ...value: unknown[]) {
    if (value.length || block) return text.apply(this, value);
    const read = block = new Set<TrackedText>();
    try {
      return text.apply(this, value);
    } finally {
      block = null;
      if (read.size && reader() === 'code') for (const node of read) markText(node, read.size > MAX_BLOCK ? 'copied' : 'read');
    }
  };
}
/** The text of more nodes than this at once is a block's, not a value's. */
const MAX_BLOCK = 6;

const DEFAULT_CLOCK = /^(?:0001|1970|1900)-01-01/;
const NOTHING = /^(?:null|undefined|none|n\/?a|nil|false|true|0(?:[.,]0+)?|[-–—.*/]+|0{2,}[-/:. 0]*)$/i;
/** Whether a value of a reply says anything. */
function says(value: unknown): value is string | number {
  if (typeof value === 'number') return Number.isFinite(value) && value !== 0;
  return typeof value === 'string' && Boolean(value.trim()) && !DEFAULT_CLOCK.test(value.trim()) && !NOTHING.test(value.trim());
}
/** A key that is a number, a date or an identifier names a value, not a field. */
const step = (key: string) => /^_?[\d-]+$|\d{5}|^[\da-f]{8}-[\da-f]{4}-|^[A-Z]{2}\d|^[a-z]{2,4}-(?=[a-z]*\d)[a-z\d]{4,}$/i.test(key) ? '{}' : key;
const short = (value: string | number) => String(value).replace(/\s+/g, ' ').trim().slice(0, 90);

function add(values: Values, path: string, value: Value): void {
  const known = values[path];
  if (!known) { values[path] = value; return; }
  // One place without a twin is enough for the value to be its own.
  if (!known.look && !value.look && known.twin !== value.twin) known.twin = undefined;
  known.filled += value.filled;
  if (value.look === 'read' || !known.look) known.look = value.look;
}

/** An element of an XML reply (`xmlDocument`), whose path is made of the elements' names. */
const isElementRecord = (node: object): node is { name: string; text: string; children: { name: string }[] } =>
  'uri' in node && 'children' in node && 'text' in node && Array.isArray(node.children) && typeof node.text === 'string';

/** The values of one tree, with the paths code read and the ones that only repeat one it read. */
function treeValues(root: Root, values: Values): void {
  const found: { path: string; value: string | number; look: Look | null }[] = [];
  const walk = (held: object, path: string) => {
    // A test may have put a part of one reply into another.
    const node = raw(held);
    const keys = looks.get(node);
    if (isElementRecord(node)) {
      if (says(node.text)) found.push({ path, value: node.text, look: keys?.get('text') ?? null });
      for (const child of node.children) walk(child, `${path}${path ? '.' : ''}${child.name}`);
      return;
    }
    for (const [key, value] of Object.entries(node) as [string, unknown][]) {
      const look = keys?.get(key) ?? null;
      const at = Array.isArray(node) ? `${path}[]` : `${path}${path ? '.' : ''}${step(key)}`;
      if (typeof value === 'object' && value !== null) walk(value, at);
      else if (says(value)) found.push({ path: at, value, look });
    }
  };
  walk(root.tree, '');
  const read = new Map<string, string>();
  for (const { path, value, look } of found) if (look && short(value).length > 2) read.set(short(value).toLowerCase(), path);
  for (const { path, value, look } of found) {
    const twin = look ? undefined : read.get(short(value).toLowerCase());
    add(values, path, { filled: 1, look, sample: short(value), twin: twin === path ? undefined : twin });
  }
}

const isElement = (node: ParentNode | ChildNode | null): node is Element => Boolean(node && 'attribs' in node);

function markupPath(node: Text): string | null {
  const steps: string[] = [];
  let markup = true;
  for (let at = node.parent; isElement(at); at = at.parent) {
    if (FRAME.has(at.name)) return null;
    if (at.name === 'html') { markup = false; break; }
    if (at.name === 'body') continue;
    const name = at.attribs.id && !/\d{3}/.test(at.attribs.id) ? `${at.name}#${at.attribs.id}` : at.attribs.class ? `${at.name}.${at.attribs.class.trim().split(/\s+/)[0]}` : at.name;
    const cells = at.name === 'td' || at.name === 'dd' ? (at.parent?.children ?? []).filter((other) => isElement(other) && other.name === at.name) : [];
    steps.unshift(cells.length > 1 ? `${name}[${cells.indexOf(at) + 1}]` : name);
  }
  // A reply without a page around it is XML, or a fragment of a page.
  return (markup ? steps : steps.slice(-5)).join(' > ');
}

function textValues(nodes: readonly TrackedText[], values: Values): void {
  let label = '';
  for (const node of nodes) {
    const value = node[TEXT];
    if (!says(value) || node[FROM]) continue;
    const path = markupPath(node);
    if (path === null) continue;
    add(values, path, { filled: 1, look: node[LOOK] ?? null, sample: short(value), label });
    label = short(value).slice(0, 40);
  }
}

/** What was parsed since the last call, `seen` included when given, and forgets it. Trees no code asked for anything are no replies. */
export function takeSeen(seen: Seen = { json: {}, markup: {} }): Seen {
  for (const root of roots) {
    if (root.code) treeValues(root, seen.json);
    root.code = false;
  }
  textValues(texts, seen.markup);
  roots.clear();
  texts = [];
  looks = new WeakMap();
  return seen;
}
