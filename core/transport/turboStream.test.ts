import { describe, expect, it } from 'vitest';
import { decodeTurboStream } from './turboStream.js';

const decode = (stream: string) => decodeTurboStream(stream, 'Synthetic');

describe('decoding a turbo-stream', () => {
  it('puts members at their places, once for each, and reads the stand-ins, dates and typed values', () => {
    expect(decode('[{"_1":2,"_3":-5,"_4":5},"a",[6,-7,7],"b","c",["D",0],1,"x"]\nP1:[]'))
      .toEqual({ a: [1, undefined, 'x'], b: null, c: '1970-01-01T00:00:00.000Z' });
    expect(decode('[{"_1":2,"_3":2},"a",{"_4":5},"b","c",1]')).toEqual({ a: { c: 1 }, b: { c: 1 } });
    expect(decode('[["SingleFetchRedirect",1],{"_2":3},"redirect","/sign-in"]')).toEqual({ $type: 'SingleFetchRedirect' });
  });

  it('refuses a stream that is not one', () => {
    for (const stream of ['', '{}', '[]', '<html></html>', '[{"_1":9},"a"]', '[{"a":1},"b"]', '[[0]]', '[-1,', '[[-9]]']) {
      expect(() => decode(stream), stream).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });
});
