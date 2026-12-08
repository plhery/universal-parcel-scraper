import { OcrWorker } from '../../core/transport/ocrWorker.js';

/** The tracker's four small letters and digits, read by the shared text model without the hook its line starts in. */
export class JiayouOcr extends OcrWorker {
  constructor() {
    super('JiaYou Express', new URL('./ocr-worker.mjs', import.meta.url));
  }
}
