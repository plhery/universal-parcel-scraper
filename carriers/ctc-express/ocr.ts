import { OcrWorker } from '../../core/transport/ocrWorker.js';

/** The tracker's four-character picture code, read by the shared text model. */
export class CtcExpressOcr extends OcrWorker {
  constructor() {
    super('CTC Express', new URL('../../core/transport/text-captcha-worker.mjs', import.meta.url), { profile: 'ctc-express' });
  }
}
