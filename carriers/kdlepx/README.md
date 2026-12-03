# KDLEPX

KDLEPX runs an air line from its Shenzhen warehouse to Japan, where Sagawa, Yamato, Japan Post, Seino or Fukuyama
delivers. Its tracker at track.kdlepx.com names the firm only by its domain and calls itself 日本专线物流查询 ("Japan
line tracking").

## How it works

1. `direct`: one `GET https://track.kdlepx.com/api/track/<number>`, the request the tracking page makes, with no
   cookie or token.
2. `retry`: one more request when the first fails to reach the tracker or hangs. The first gets half of the budget.

## Notes

- Only `{"found":false}` is not found. Any other status but HTTP 200, a reply without `found`, and a shipment that
  names another number are errors.
- The line's six stages come in `timeline`, each `reached` or not; reached ones become scans staged by their key. The
  page reads their `time` as an instant; one written without an offset is kept as a wall clock.
- Once a Japanese carrier takes the parcel, `carrierName` and `deliveryNo` name it as the delivering carrier, and the
  rows the line copies from that carrier's tracker follow as scans on their wall clocks, staged by the shared wording
  rules. A row whose day cannot be read is left out.
- `delivered` drives the page's 已签收 banner; the adapter reads it as delivered.
- The time the line last copied the Japanese carrier's rows is not read.

## Limitations

- No KDLEPX parcel has been seen found: the found reply is read as the tracking page's script draws it. The live check
  covers the route and its not-found answer.
- No weight or expected delivery.

## Numbers

No public page shows a KDLEPX number, so there is no rule and detection never offers the carrier. The adapter takes 4
to 40 letters, digits and hyphens with a digit.

## Links

`track.kdlepx.com/?no=<number>` looks the number up, and the library reads the number from that address.

## Testing

Set `KDLEPX_TRACKING_NUMBER` (and `KDLEPX_UNKNOWN_NUMBER` for the not-found answer) outside the repository and run
`npm run test:carriers:live -- carriers/kdlepx`.
