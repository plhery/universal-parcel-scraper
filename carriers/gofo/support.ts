import { GOFO_SUPPORT_LINE } from '../../core/result/plainWords.js';

/** A GOFO scan's wording without the support line it ends with; a scan worded only by that line keeps it. */
export function withoutGofoSupportLine(text: string): string {
  return text.replace(GOFO_SUPPORT_LINE, '');
}
