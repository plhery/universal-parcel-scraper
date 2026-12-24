import { OcrWorker } from '../../core/transport/ocrWorker.js';

/** The tracker's four-digit verify code, read by the shared text model. */
export class OneExpressOcr extends OcrWorker {
  constructor() {
    super('OneExpress', new URL('../../core/transport/text-captcha-worker.mjs', import.meta.url), { profile: 'one-express-au' });
  }
}
