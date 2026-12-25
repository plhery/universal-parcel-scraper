/** What a test can change for every file after it: the runtime's globals, their functions, the environment variables and the listeners of the process. */
const HOLDERS: Readonly<Record<string, object>> = {
  globalThis, JSON, Math, Date, 'Date.prototype': Date.prototype, Intl, performance, 'Response.prototype': Response.prototype,
  AbortSignal, process, 'process.env': process.env, console, Error,
};
/**
 * What a package changes once, as it loads, and a file after it finds with the package: libvips, under sharp, names its
 * folder, and playwright-core brings zod's registry and graceful-fs's `cwd`. The two of an emitter count its listeners,
 * which are held by themselves.
 */
const LEFT_OUT = new Set(['process.env.VIPSHOME', '__zod_globalConfig', '__zod_globalRegistry', 'process.chdir', 'process.cwd', 'process._events', 'process._eventsCount']);

interface Property { readonly holder: object; readonly key: string; readonly property: PropertyDescriptor }
type Listener = (...args: unknown[]) => void;
export interface Held { readonly properties: ReadonlyMap<string, Property>; readonly listeners: ReadonlyMap<string | symbol, readonly Listener[]> }

export function held(): Held {
  const properties = new Map<string, Property>();
  for (const [name, holder] of Object.entries(HOLDERS)) {
    for (const key of Object.getOwnPropertyNames(holder)) {
      const property = Object.getOwnPropertyDescriptor(holder, key);
      const label = name === 'globalThis' ? key : `${name}.${key}`;
      if (property && !LEFT_OUT.has(label)) properties.set(label, { holder, key, property });
    }
  }
  return { properties, listeners: new Map(process.eventNames().map((event) => [event, process.rawListeners(event as 'exit') as Listener[]])) };
}

/** An accessor counts by its getter: some of the runtime's own make their value when first read. */
const value = (entry: Property | undefined): unknown => entry && ('value' in entry.property ? entry.property.value as unknown : Reflect.get(entry.property, 'get'));

/** Puts back what is no longer as it was held, and names it. */
export function putBack(before: Held): string[] {
  const after = held(), names: string[] = [];
  for (const name of new Set([...before.properties.keys(), ...after.properties.keys()])) {
    const was = before.properties.get(name), is = after.properties.get(name);
    if (was && is ? Object.is(value(was), value(is)) : was === is) continue;
    names.push(name);
    if (was) Object.defineProperty(was.holder, was.key, was.property);
    else Reflect.deleteProperty(is!.holder, is!.key);
  }
  for (const event of new Set([...before.listeners.keys(), ...after.listeners.keys()])) {
    const was = before.listeners.get(event) ?? [], is = after.listeners.get(event) ?? [];
    if (was.length === is.length && was.every((listener, index) => listener === is[index])) continue;
    names.push(`the listeners of process for ${String(event)}`);
    process.removeAllListeners(event);
    for (const listener of was) process.on(event, listener);
  }
  return names.sort();
}
