import { SchemaError } from '../errors/index.js';

// Turbo-stream's stand-ins for values JSON lacks.
const SPECIAL = new Map<number, unknown>([[-1, undefined], [-2, Number.NaN], [-3, -Infinity], [-4, -0], [-5, null],
  [-6, Infinity], [-7, undefined]]);
const MAX_DEPTH = 64;

/**
 * The first line of a turbo-stream, which React Router writes a route's data as, decoded: objects and arrays hold
 * the indexes of their members, negative indexes stand for values JSON lacks and a typed value is an array headed by
 * its type's name. A date becomes its ISO instant; other typed values, a thrown response or a redirect, keep only
 * their type. A stream that is anything else is a changed page, a schema error of the provider.
 */
export function decodeTurboStream(stream: string, provider: string): unknown {
  const invalid = () => new SchemaError(provider, `${provider} returned an invalid tracking page stream`);
  let values: unknown;
  try { values = JSON.parse(stream.split('\n', 1)[0]!); } catch { throw invalid(); }
  if (!Array.isArray(values) || !values.length) throw invalid();
  const table: readonly unknown[] = values;
  const done = new Map<number, unknown>();
  const open = new Set<number>();
  const read = (index: unknown, depth: number): unknown => {
    if (typeof index !== 'number' || !Number.isInteger(index) || index >= table.length) throw invalid();
    if (index < 0) {
      if (!SPECIAL.has(index)) throw invalid();
      return SPECIAL.get(index);
    }
    if (done.has(index)) return done.get(index);
    if (open.has(index) || depth > MAX_DEPTH) throw invalid();
    const value = table[index];
    if (value === null || typeof value !== 'object') {
      done.set(index, value);
      return value;
    }
    open.add(index);
    let decoded: unknown;
    if (Array.isArray(value) && typeof value[0] === 'string') {
      const instant = value[0] === 'D' && typeof value[1] === 'number' ? new Date(value[1]) : null;
      decoded = instant && Number.isFinite(instant.getTime()) ? instant.toISOString() : { $type: value[0] };
    } else if (Array.isArray(value)) {
      decoded = value.map((member) => read(member, depth + 1));
    } else {
      decoded = Object.fromEntries(Object.entries(value).map(([key, member]) => {
        const name = /^_\d{1,9}$/.test(key) ? table[Number(key.slice(1))] : undefined;
        if (typeof name !== 'string') throw invalid();
        return [name, read(member, depth + 1)];
      }));
    }
    open.delete(index);
    done.set(index, decoded);
    return decoded;
  };
  return read(0, 0);
}
