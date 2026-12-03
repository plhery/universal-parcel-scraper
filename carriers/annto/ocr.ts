import { OcrWorker } from '../../core/transport/ocrWorker.js';

/** The waybill query's four-letter picture code, read by the shared text model. */
export class AnntoOcr extends OcrWorker {
  constructor() {
    super('ANNTO', new URL('../../core/transport/text-captcha-worker.mjs', import.meta.url), { profile: 'annto' });
  }
}
