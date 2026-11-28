import { OcrWorker } from '../../core/transport/ocrWorker.js';

/** The tracker's four-digit verify code, read by the shared text model. */
export class TcxfxOcr extends OcrWorker {
  constructor() {
    super('Zhengxin Xiaofeixia', new URL('../../core/transport/text-captcha-worker.mjs', import.meta.url), { profile: 'tcxfx' });
  }
}
