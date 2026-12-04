# Fits Cargo

Tracks air waybills of EightD, trading as Fits Cargo, the cargo carrier of Sri Lanka's Fits Air,
IATA code 8D. It flies freight on its own aircraft and on partner airlines under its own air
waybill. Its site, eightd.net, tracks those waybills.

## How it works

1. `direct`: one GET of the tracking page, `track-shipments`, for the CSRF token its script holds
   and the cookies it sets, then a POST of `{"awbNo": "319-<serial>"}` as JSON to
   `track-shipments/details` with that token and those cookies, as the page's script does. No
   login is asked.
2. `retry`: an attempt that fails to reach the tracker, or hangs, is made again with a fresh page.

A found reply is read in the layout the page's script renders: `booking` with the origin and
destination airports, the weights and the pieces, and `trackingHistory`, rows of `date`, `note`
and `current_location`. Recognition asks the same lookup.

## Notes

- No Fits Cargo waybill has been seen found, so the found layout is the page script's, and the
  status map holds no wording: the shared wording rules stage the notes, and the rest keep no
  stage.
- The tracker answers an unknown waybill with HTTP 404 and "Unable to fetch tracking details right
  now.", the same words it gives for a failure, so that answer is inconclusive and the adapter
  never reports not found.
- The reply does not name the waybill, so the answer cannot be checked against the number asked.
- Rows carry no offset and the airports are anywhere on the network, so every row keeps its wall
  clock. The script picks the latest row by its clock; the adapter orders rows the same way.
- The gross weight is read; the airports and pieces are not.
- The page's second form tracks agent codes, a reference other than the waybill; the adapter does
  not ask it.

## Limitations

- No delivery estimate, no instants, no not-found.

## Numbers

Its air waybills are the prefix 319 and eight digits whose last is the check digit of the seven
before it. No public page shows one, so there is no rule and the corpus holds no sample.

## Links

The tracker takes the number only from its form, so no address opens one shipment.

## Testing

Set `FITS_CARGO_TRACKING_NUMBER` (and `FITS_CARGO_UNKNOWN_NUMBER` for the inconclusive answer)
outside the repository and run `npm run test:carriers:live -- carriers/fits-cargo`.
