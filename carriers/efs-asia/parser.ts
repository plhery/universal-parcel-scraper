/**
 * EFS Asia's tracker, `web.efs.asia/script/users/tracking.php?mode=search&search_no=<number>`, an install of the same
 * LMS as Doora Logistics': a page drawn on the server for a house waybill or a reference, which repeats the number in
 * its search box (`search_no`) and lists the scans in the LMS table (`No.`, `Date`, `Time`, `Area`, `Status`,
 * `Status(KOR)`, `Remarks`), oldest first. For a number it does not hold the table has the single row
 * "Unregistered or Incorrect Tracking Number". Doora's reading of that page is used unchanged.
 *
 * EFS's install draws a scan row without the id (`tr1`, ...) Doora's gives it, and writes the remark in the row's last
 * cell rather than in a hidden row of its own: the rows are numbered first, as Doora's are. The shipper and consignee
 * names, the order number, the remarks (weights, towns, signatures) and the delivery partner the page names are not read.
 */
import { InvalidInputError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { parseLmsTrackingPage } from '../doora-logistics/parser.js';

export const PROVIDER = 'EFS Asia';
export const EFS_MAX_BYTES = 512 * 1024;
// The search box takes a house waybill or a reference of up to 30 characters. Taken here as 5 to 30 letters, digits
// and hyphens with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{5,30}$/;
// The scan table's last header, by which the LMS reading finds the table.
const HEADER = /<th\b[^>]*>\s*Status\s*\(KOR\)\s*<\/th>/i;
// A row's tag and what follows it up to the next row.
const ROW = /<tr\b([^>]*)>([\s\S]*?)(?=<tr\b|$)/gi;

const squeeze = (value: string) => value.toUpperCase().replace(/\s+/gu, '');

/** An EFS number, upper case and without spaces. */
export function normalizeEfsNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? squeeze(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 5 to 30 letters, digits and hyphens`);
  return number;
}

/**
 * The page with the scan rows numbered as Doora's install numbers them: each shown row of cells without an id. The
 * header row has no cell and the not-found row a single one; a hidden row, or one that has an id, is left as it is.
 */
export function numberLmsRows(body: string): string {
  const header = HEADER.exec(body);
  if (!header) return body;
  const end = body.indexOf('</table>', header.index);
  const stop = end < 0 ? body.length : end;
  let index = 0;
  const table = body.slice(header.index, stop).replace(ROW, (row, attributes: string, content: string) => {
    if (/\bid\s*=|display\s*:\s*none/i.test(attributes) || (content.match(/<td\b/gi) ?? []).length < 2) return row;
    index += 1;
    return `<tr id='tr${index}'${attributes}>${content}`;
  });
  return body.slice(0, header.index) + table + body.slice(stop);
}

/** EFS's LMS page for one number: the scans newest first, on their wall clocks. */
export function parseEfsReply(body: string, raw: string): CarrierResult {
  return parseLmsTrackingPage(numberLmsRows(body), normalizeEfsNumber(raw), PROVIDER);
}
