import { OcrWorker } from '../../core/transport/ocrWorker.js';

/** The order search's four-digit picture code, read by the shared text model. */
export class RrsLogisticsOcr extends OcrWorker {
  constructor() {
    super('RRS Logistics', new URL('../../core/transport/text-captcha-worker.mjs', import.meta.url), { profile: 'rrs-logistics' });
  }
}
