# DK Logistics

DK Logistics parcels are tracked on its own tracker.

DK Logistics, DK LOGISTICS OÜ of Tallinn, is an Estonian international courier and forwarder for
documents and small parcels, with air and road freight and customs clearance.

## Numbers

Its tracking page finds a shipment by its waybill (HAWB) number or by a reference. Archived lookups show
waybills of EE and nine digits, the same shape as GLS Italy's numbers, so there is no rule.

## How it works

The tracking form posts the waybill to a handler that redirects to `www.dkl.ee/{lang}/hawb/{number}`, a page
the server renders without a session or CAPTCHA. The adapter reads the English page: the summary, bound to
the waybill by its document number or reference, and the scans' dates, wording and places. A lookup that
fails to reach the tracker or hangs gets one more try.

- A page with the form alone is a waybill the tracker does not hold: not found.
- A summary without scans has no history yet.
- A form that shows another number, or a summary for another waybill, is inconclusive. HTTP 429 is a rate
  limit, Cloudflare's browser check a challenge, and another HTTP answer an unavailable tracker.

## Notes

- The page says its times are local to the place of each scan, so they stay wall clocks. DK Logistics' own
  scans carry a date without a time of day.
- Scans carry no codes, so the shared wording rules stage them. The summary's status sets the stage only when
  it says delivered.
- A delivery's scan names the signer and repeats the signer as its place; the adapter keeps neither. The
  comments beside DK Logistics' own scans are left out too.
- Older pages gave a partner's waybill as the document number and DK Logistics' as the reference, so either
  binds the reply.
- The found page is the live reply for an archived waybill, which shows only DK Logistics' pickup now. The
  layout with a partner's timed scans and a delivery comes from the archived lookups, in a synthetic fixture.

## Links

The redirect's address, `www.dkl.ee/{lang}/hawb/{number}` with `en`, `ee` or `ru`, opens one waybill.

## Testing

Set `DK_LOGISTICS_EE_TRACKING_NUMBER` outside the repository for a found parcel and run
`npm run test:carriers:live -- carriers/dk-logistics-ee`. The not-found check asks an invented number, or
`DK_LOGISTICS_EE_UNKNOWN_NUMBER` when set.
