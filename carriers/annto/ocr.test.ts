import { readFileSync } from 'node:fs';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { AnntoOcr } from './ocr.js';

const picture = (answer: string) => readFileSync(new URL(`./fixtures/captcha-${answer}.jpg`, import.meta.url));

describe('ANNTO picture code OCR', () => {
  it('reads pictures the waybill query served, and refuses another geometry or format', async () => {
    const worker = new AnntoOcr();
    try {
      for (const answer of ['YNYV', 'AJXM', 'JNGU', 'UQCE']) {
        expect((await worker.solve(picture(answer), AbortSignal.timeout(15_000))).toUpperCase()).toBe(answer);
      }
      const larger = await sharp(picture('YNYV')).resize(120, 40, { fit: 'fill' }).jpeg().toBuffer();
      await expect(worker.solve(larger, AbortSignal.timeout(5_000))).rejects.toMatchObject({ kind: 'challenge' });
      const png = await sharp(picture('YNYV')).png().toBuffer();
      await expect(worker.solve(png, AbortSignal.timeout(5_000))).rejects.toMatchObject({ kind: 'challenge' });
    } finally { await worker.close(); }
  }, 30_000);
});
