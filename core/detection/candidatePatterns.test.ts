import { describe, expect, it } from 'vitest';
import { CARRIER_CATALOG } from '#catalog';
import { TRACKING_CANDIDATE_PATTERNS } from './candidatePatterns.js';

describe('the shapes of a number inside a text', () => {
  it('reads the digits of one number whole, whatever parts them, and parts two numbers', () => {
    const read = (text: string) => TRACKING_CANDIDATE_PATTERNS.flatMap((pattern) => text.match(new RegExp(pattern)) ?? []);
    for (const whole of ['99.34.123456.78901234', '99 34 123456 78901234', '1234-5678-9012', '1111 2222 3333 4444']) {
      expect(read(`Swiss Post ${whole}`)).toContain(whole);
    }
    expect(read('123456789012 10115 Berlin')).toContain('123456789012');
    expect(read('123456789012 10115 Berlin')).not.toContain('123456789012 10115');
  });

  // The apps that bundle these patterns and the catalog's read them with Apple's engine too: "1111 2222 3333 4444" came
  // out as its first twelve digits when a look-behind opened an alternative of the digits' counted loop.
  it('opens no alternative inside a counted loop with a look-behind', () => {
    const sources = [...TRACKING_CANDIDATE_PATTERNS.map(({ source }) => source), ...strings(CARRIER_CATALOG)];
    expect(sources.length).toBeGreaterThan(1_000);
    expect(sources.filter(loopsOverLookBehindAlternative)).toEqual([]);
  });

  it('knows the shape Apple\'s engine misreads', () => {
    for (const misread of [
      '(?:(?:[.-]|(?<![0-9]{10})\\s(?![0-9]{10}))?\\d){12,34}', '(?:(?<=a)b|c)+', '(?:x(?:c|(?<!a)b))*', '(?:a|(?<=[)|])b){2}',
    ]) expect(loopsOverLookBehindAlternative(misread), misread).toBe(true);
    for (const read of [
      '(?:(?:[.-]|\\s(?<![0-9]{10}\\s))?\\d){12,34}', '(?:(?<=[0-9]{10})|(?!\\d))', '(?:(?<=a)b|c)?', '(?<!\\d)(?:a|b)+', '(?:[|(?<=]a){2}',
    ]) expect(loopsOverLookBehindAlternative(read), read).toBe(false);
  });
});

/** Every text the catalog holds, whichever of its fields are patterns. */
function strings(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  return value && typeof value === 'object' ? Object.values(value).flatMap(strings) : [];
}

/** Whether a group that repeats holds, at any depth, alternatives one of which opens with a look-behind. */
function loopsOverLookBehindAlternative(source: string): boolean {
  if (!/\(\?<[!=]/.test(source)) return false;
  const groups = [{ alternatives: 1, lookBehind: false, misread: false }];
  let opens = true;
  // An escape, a class, a group's opening, a bar, a group's end with its repetition, or any other character.
  for (const [token, repeat] of source.matchAll(/\\.|\[(?:\\.|[^\]\\])*\]|\((?:\?(?:[:=!]|<[=!]|<\w+>))?|\)([*+]|\{\d+(?:,\d*)?\})?|[^]/gu)) {
    const group = groups.at(-1)!;
    if (token.startsWith('(')) {
      group.lookBehind ||= opens && /^\(\?<[!=]/.test(token);
      groups.push({ alternatives: 1, lookBehind: false, misread: false });
    } else if (token === '|') {
      group.alternatives += 1;
    } else if (token.startsWith(')')) {
      groups.pop();
      const misread = group.misread || (group.alternatives > 1 && group.lookBehind);
      if (misread && repeat && !/^\{(?:0,)?1\}$/.test(repeat)) return true;
      groups.at(-1)!.misread ||= misread;
    }
    opens = token.startsWith('(') || token === '|';
  }
  return false;
}
