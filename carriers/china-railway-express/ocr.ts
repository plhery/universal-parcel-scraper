import { OcrWorker } from '../../core/transport/ocrWorker.js';

/** The waybill search's four-character picture code, read by the shared text model. */
export class ChinaRailwayExpressOcr extends OcrWorker {
  constructor() {
    super('China Railway Express', new URL('../../core/transport/text-captcha-worker.mjs', import.meta.url), { profile: 'china-railway-express' });
  }
}
