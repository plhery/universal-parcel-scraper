# BicLogi Service

BicLogi Service (株式会社ビックロジサービス), the Bic Camera group's logistics company, delivers and installs the
appliances and furniture the group's shops sell. Its tracker, trace.delivery-tms.jp,
runs KITOHA's ニナウ (Ninow) trace for the BIC tenant alone.

## How it works

1. `direct`: one `GET https://trace.delivery-tms.jp/status?voucher={number}`, the page the tracker's search form
   redirects to, with no session, token or check.
2. `retry`: one more request when the first fails to reach the tracker or hangs. The first gets half of the budget.

## Notes

- The page is rendered on the server: a summary (number, planned day, booked slot, latest state, delivering company)
  and the rows with their day, time and depot. The summary must name the number asked.
- A number the tracker holds nothing under gets the bare page with a dialog: 該当する配送状況が見つからない、または、
  配送会社が受け取り前の情報です (nothing found, or the warehouse has not handed the parcel over yet). Only that dialog
  is not found; another dialog is inconclusive, and a page without the tracker's title, footer or dialog script is a
  schema error.
- The tracker shows no codes. The four states seen are mapped by their wording; 配達営業所到着 carries the depot in
  brackets, which the map drops. 営業所出発, the delivering depot's departure on the delivery day, is out for delivery.
- Rows give no zone: each keeps its wall clock in `local_time`. The planned day is the delivery estimate until the
  parcel is delivered. The booked slot (指定時間帯) is left out.
- The tracker drops a delivery some months after it ends: an archived sample it no longer holds answers not found.

## Limitations

- No proof of delivery, weight or offset clocks.

## Numbers

The numbers seen have thirteen digits with no check digit, a shape many carriers share, so there is no rule and
detection never offers the carrier. The adapter takes ten to sixteen digits. The samples and their sources are in
[`numbers.json`](numbers.json).

## Testing

`npm run test:carriers:live -- carriers/bic-logi-service`

The live test tracks the first public sample; `BIC_LOGI_SERVICE_TRACKING_NUMBER` tracks another number, and
`BIC_LOGI_SERVICE_UNKNOWN_NUMBER` replaces the invented number of the not-found check.
