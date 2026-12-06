# CTC Express

CTC Express parcels are tracked on its own tracker.

CTC Express (全統物流, Chyuan-Toong Logistics) is a Taipei express carrier delivering parcels across Taiwan from
its own stations. Its site is ctc-express.com.tw.

## Numbers

Its tracker takes a consignment note, query or hand-written note number (托運單號, 查件單號, 手開單號). The public
consignments in `numbers.json` come from one customer's open-source integration and are R, the date as YYMMDD and
five digits. CTC Express does not say whether every customer's numbers follow that layout, and Colis Privé numbers
share it, so there is no rule.

## How it works

The tracking page at a.ctc-expresstms2.com.tw asks `m.ctc-expresstms2.com.tw/api/v1/public/rucaptcha` for a
four-character picture code and the session it is kept in, then posts the number, the code and the session to
`/public/shipment_logs`. The adapter does the same, without a cookie or browser, and reads the picture with the
shared text model.

- A code the server refuses gets HTTP 422 and 驗證碼無效 ("invalid code"); the adapter then asks a new picture,
  up to five, and a lookup that solves none is a challenge. A reading that is not four letters and digits is not
  sent.
- After a solved code, an empty list is a number the tracker does not hold: not found. Rows are the consignment's
  history: a status code, its time and the station. Another 422 is inconclusive, and HTTP 429 a rate limit.

## Notes

- The page labels the status codes in Chinese, and the map stages them by code. Driver assignments and an abnormal
  closing are left out of the history, as the page leaves them out; a consignment with only those has no history.
  An empty run and the order's closing say nothing about the parcel and keep no stage.
- A time that states its offset keeps it. One without an offset, as in a public consignment's reply, is kept as a
  wall clock, read in Taipei time.
- The model reads about two pictures in three.

## Links

Its tracker has no address for a single number, so no link names it.

## Testing

Set `CTC_EXPRESS_TRACKING_NUMBER` outside the repository for a found consignment and run
`npm run test:carriers:live -- carriers/ctc-express`. The not-found check asks an invented number, or
`CTC_EXPRESS_UNKNOWN_NUMBER` when set.
