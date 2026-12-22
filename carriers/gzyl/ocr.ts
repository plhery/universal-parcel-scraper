import { OcrWorker } from '../../core/transport/ocrWorker.js';

// "3+14=?" or "12-11=?", numbers to twenty. The model drops most minus signs, never the plus, and reads the question mark as a digit.
const SUM = /^(\d{1,2})([+-]?)(\d{1,2})=/;
const CODE = /^[A-Z0-9]{4}$/;

/**
 * The answer the model's reading of a picture gives: its four characters, or a sum's result; empty for any other
 * reading. Digits without a sign are a subtraction. The platform's results are never negative, so the digits split in
 * one way: "171" is 17-1, "1211" is 12-11.
 */
export function hualeiPictureAnswer(reading: string): string {
  const [, left, sign, right] = SUM.exec(reading) ?? [];
  if (left && right) {
    const result = sign === '+' ? Number(left) + Number(right) : Number(left) - Number(right);
    return result < 0 ? '' : String(result);
  }
  const code = reading.toUpperCase();
  return CODE.test(code) ? code : '';
}

/** The Hualei picture check's answer, read by the shared text model once a picture needs reading. */
export class HualeiOcr extends OcrWorker {
  constructor(provider = 'Hualei') {
    super(provider, new URL('../../core/transport/text-captcha-worker.mjs', import.meta.url), { profile: 'hualei' });
  }

  override async solve(bytes: Uint8Array, signal: AbortSignal): Promise<string> {
    return hualeiPictureAnswer(await super.solve(bytes, signal));
  }
}
