# Conwest Logistics

Conwest Logistics GmbH, of Aachen, handles cross-border e-commerce: relabelling, warehousing,
customs, trucking, groupage and express parcels in Germany, Belgium and Poland.

## How it works

1. `direct`: `POST https://conwest-logistics.com/u/selectTTrackRecordInfo` with the JSON the home page's tracking
   box posts: `id`, the number alone. The lookup needs no session.
2. `retry`: one more read after a network failure or a timeout. The first gets half of the budget.

- The reply is `code` and `data`, keyed by the number asked, which must be the key: a list of scans, newest first,
  each a code, a wall clock and a wording.
- A number the tracker holds nothing for gets code 10148 and the message "跟踪号:<number>无物流信息" ("no tracking
  information"), which must name the number asked. Only that answer is not found. Another code is inconclusive, a
  redirect or an error status is a tracker out of service, HTTP 403 or a verification page is a challenge, and a
  reply that is not the expected JSON is a schema failure.

## Numbers

The tracking box on its home page takes up to fifty parcel numbers or track IDs. No public page
shows one, so there is no rule.

## Notes

- The scan codes stage the scans as the home page shows them: `YCJ` and `YDD` Preadvice, `YZC`, `QR`, `YTQ` and
  `YSZ` In transit, and `YQS` Delivered. The page shows any other code as Preadvice on an "In transit" progress
  bar, so such a scan is staged by its wording alone. The newest staged scan leads.
- Scan times carry no zone and are kept as wall clocks in `local_time`.
- No public number is known, so the parcel reply is checked against a synthetic reply in the shape the page's
  script reads.

## Testing

Set `CONWEST_LOGISTICS_TRACKING_NUMBER` outside the repository and run
`npm run test:carriers:live -- carriers/conwest-logistics`. The not-found check asks for a public China Post sample
unless `CONWEST_LOGISTICS_UNKNOWN_NUMBER` names another number.
