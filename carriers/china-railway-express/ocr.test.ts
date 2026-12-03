import { readFileSync } from 'node:fs';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { ChinaRailwayExpressOcr } from './ocr.js';

const picture = (answer: string) => readFileSync(new URL(`./fixtures/captcha-${answer}.jpg`, import.meta.url));

describe('China Railway Express picture code OCR', () => {
  it('reads pictures the waybill search served, and refuses another geometry or format', async () => {
    const worker = new ChinaRailwayExpressOcr();
    try {
      for (const answer of ['B6VK', 'nMrm', 'np5F', 'BNhC']) {
        expect((await worker.solve(picture(answer), AbortSignal.timeout(15_000))).toLowerCase()).toBe(answer.toLowerCase());
      }
      const smaller = await sharp(picture('B6VK')).resize(112, 52, { fit: 'fill' }).jpeg().toBuffer();
      await expect(worker.solve(smaller, AbortSignal.timeout(5_000))).rejects.toMatchObject({ kind: 'challenge' });
      const png = await sharp(picture('B6VK')).png().toBuffer();
      await expect(worker.solve(png, AbortSignal.timeout(5_000))).rejects.toMatchObject({ kind: 'challenge' });
    } finally { await worker.close(); }
  }, 30_000);
});
