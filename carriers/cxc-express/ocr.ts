import { OcrWorker } from '../../core/transport/ocrWorker.js';

/** The tracking form's four-character picture code, read by the shared text model. */
export class CxcExpressOcr extends OcrWorker {
  constructor() {
    super('CXC Express', new URL('../../core/transport/text-captcha-worker.mjs', import.meta.url), { profile: 'cxc-express' });
  }
}
