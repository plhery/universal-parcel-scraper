# Yilu Yunzhuan

Yilu Yunzhuan (一路运转) is a parcel forwarder in Redmond, Washington, that carries parcels from the US to
China, has them cleared and hands them to a courier in China. Its site, www.16zcn.com, tracks its waybills.

## How it works

1. `direct`: one `GET https://www.16zcn.com/select/?num=<number>`, the page the home page's box opens. It
   renders the waybill's rows on the server; no session, captcha or account. The picture code on the home page
   guards its own box, not this page.
2. `retry`: one more try when the request fails to reach the site or hangs.

The page holds one table headed `运单编号：<number>`, followed, once the parcel is handed over, by
`转运至：<courier>（<courier's waybill>）`. Its rows are a time and a wording, oldest first. An unknown waybill
gets a table whose one cell says `没有该运单的信息！`, read as not found. A table for another number or a page
without the table is a changed page.

## Notes

- The rows keep their wall clock: the page gives no zone, and the parcel's rows are written on both sides of
  the Pacific. The catalog's zone is the firm's office, the US Pacific.
- The courier named in the heading becomes the delivery carrier when it is one of China's couriers and its own
  rules take the waybill; the courier's history is not read.
- The first row ends with a courtesy note in brackets, which is dropped. The repeated hand-over line under the
  rows and a hidden notice row are not rows.
- The firm's wordings are in [`statuses.json`](statuses.json); others fall to the shared wording rules.

## Limitations

No delivery estimate, weight, location or recipient.

## Numbers

The one public waybill is YLA, four digits and two letters. One sample does not establish the firm's number
family, so no rule claims it and the adapter answers explicit selection. The sample and its source are in
[`numbers.json`](numbers.json).

## Testing

`YILUYZ_TRACKING_NUMBER=… YILUYZ_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/yiluyz`
