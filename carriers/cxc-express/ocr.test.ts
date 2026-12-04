import { readFileSync } from 'node:fs';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { CxcExpressOcr } from './ocr.js';

const picture = (answer: string) => readFileSync(new URL(`./fixtures/captcha-${answer}.png`, import.meta.url));

describe('CXC Express picture code OCR', () => {
  it('reads pictures the tracker served, and refuses another geometry or format', async () => {
    const worker = new CxcExpressOcr();
    try {
      for (const answer of ['Npkh', 'y99h', 'd43p']) {
        expect(await worker.solve(picture(answer), AbortSignal.timeout(15_000))).toBe(answer);
      }
      const smaller = await sharp(picture('y99h')).resize(80, 30, { fit: 'fill' }).png().toBuffer();
      await expect(worker.solve(smaller, AbortSignal.timeout(5_000))).rejects.toMatchObject({ kind: 'challenge' });
      const jpeg = await sharp(picture('y99h')).jpeg().toBuffer();
      await expect(worker.solve(jpeg, AbortSignal.timeout(5_000))).rejects.toMatchObject({ kind: 'challenge' });
    } finally { await worker.close(); }
  }, 30_000);
});
