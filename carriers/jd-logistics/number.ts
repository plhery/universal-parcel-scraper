/**
 * A box's number (包裹号), the larger barcode of JD's label: the waybill, the box's place and the count of boxes, printed
 * `<waybill>-1-1-` and read without its dashes. Only a lettered series: a box of a `JD0` waybill is all digits after
 * `JD`, as other carriers' numbers are.
 */
const BOX = /^(JD(?:[A-Z]\d{12}|[A-Z]{2}\d{11}))([1-9])([1-9]\d?)$/;

/** The waybill of a box's number, which JD's trackers ask for. Null for any other number. */
export function jdBoxWaybill(number: string): string | null {
  const box = BOX.exec(number);
  return box && Number(box[2]) <= Number(box[3]) ? box[1]! : null;
}
