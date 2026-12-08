import { readFileSync } from 'node:fs';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import characters from '../../core/transport/text-captcha-model/characters.json' with { type: 'json' };
import { decodeJiayouLogits } from './ocr-worker.mjs';
import { JiayouOcr } from './ocr.js';

const picture = (answer: string) => readFileSync(new URL(`./fixtures/captcha-${answer}.jpg`, import.meta.url));
const label = (character: string) => Number(Object.entries(characters).find(([, value]) => value === character)![0]);

describe('JiaYou picture code OCR', () => {
  it('reads each step as a small letter or digit, a capital and its small letter together', () => {
    const steps = 6, classes = 8210;
    const data = new Float32Array(steps * classes).fill(-10);
    const mark = (step: number, character: string, score: number) => { data[step * classes + label(character)] = score; };
    mark(0, 'f', 5);
    // A capital Z and a small z, each scored below an x, read as z with their summed weight.
    mark(1, 'Z', 3); mark(1, 'z', 3); mark(1, 'x', 3.5);
    mark(2, 'z', 5);
    mark(3, '', 5);
    mark(4, 'r', 5);
    mark(5, 'A', 5);
    expect(decodeJiayouLogits(data, [steps, 1, classes])).toBe('fzra');
    expect(() => decodeJiayouLogits(data, [steps, classes])).toThrow('invalid tensor');
    data[0] = Number.NaN;
    expect(() => decodeJiayouLogits(data, [steps, 1, classes])).toThrow('invalid score');
  });

  it('reads pictures the tracker accepted, and refuses another geometry or format', async () => {
    const worker = new JiayouOcr();
    try {
      for (const answer of ['fzra', '770j', 'l4ho']) expect(await worker.solve(picture(answer), AbortSignal.timeout(15_000))).toBe(answer);
      const wider = await sharp(picture('fzra')).resize(240, 60, { fit: 'fill' }).jpeg().toBuffer();
      await expect(worker.solve(wider, AbortSignal.timeout(5_000))).rejects.toMatchObject({ kind: 'challenge' });
      const png = await sharp(picture('fzra')).png().toBuffer();
      await expect(worker.solve(png, AbortSignal.timeout(5_000))).rejects.toMatchObject({ kind: 'challenge' });
    } finally { await worker.close(); }
  }, 30_000);
});
