# Express One Montenegro

Express One Montenegro parcels are tracked through the lookup its tracking page makes.

Express One Montenegro d.o.o., of Podgorica, is a Montenegrin courier that delivers parcels to
homes and businesses across Montenegro, with regional and international transport. AntSoft
built its site and tracker, on its own host, as it built those of
[City Express](../city-express-rs/README.md) in Serbia. Its tracker is not the one
[Express One](../express-one/README.md) uses in Hungary or the one of
[Express One Bulgaria](../express-one-bg/README.md), so the three are kept apart.

## Numbers

Its tracking page asks for a shipment centre, 499 001 or 499 005, and a shipment or parcel number
in digits, or for a sender's reference with the sender's partner number. Its notice for an unknown
number gives the layout: the centre, eight digits and, for one parcel, two more. The adapter takes
those fourteen or sixteen digits. No public page shows a whole number, so there is no rule.

## How it works

1. `direct`: one `GET https://expressone.me/pracenje-posiljke`, which opens an anonymous session
   (`JSESSIONID`) and puts its CSRF token in a `meta` tag. Then one
   `GET https://expressone.me/htmx-fragment/shipment-trace-by-number-result` with
   `track-trace-page-shipment-center={centre}` and `track-trace-page-shipment-number={eight digits}`,
   the session cookie, the token in `X-CSRF-TOKEN` and `HX-Request: true`, as the page's htmx form
   sends it.
2. `retry`: both requests once more, in a new session, when one fails to reach the site or hangs.
   The first try gets half of the budget, so the retry fits in the rest.

- The reply is the HTML the page shows: the status, the shipment's number and details, then the
  scans of each parcel, newest first, each a clock, the depot and the wording.
- An unknown number gets "Pošiljka sa ovim brojem ne postoji ili još uvek nema status", read as
  not found. A shipment entered but not yet scanned gets the same notice.
- The site's own 403 page for a refused or expired session is inconclusive, and so is a reply for
  another shipment or parcel. HTTP 429 is a rate limit, another 403 or a bot check a challenge, and
  a redirect or a 404 a moved route.
- Recognition makes the same requests.

## Notes

- The fragment is the one [City Express](../city-express-rs/README.md)'s tracker gives, and the
  adapter reads it the same way: the reply must print the shipment asked for, a parcel number reads
  that parcel's scans, a scan two parcels share is kept once, and the status above the scans decides
  a delivery, a return or a problem for the whole shipment.
- The site answers in Montenegrin only. Scans are staged by City Express's wordings, in their
  Montenegrin spelling too, else the shared wording rules.
- Each scan's date and minute have no zone and stay `local_time`.
- The destination is the recipient's postcode and town, and the weight is the whole shipment's. The
  sender's town and postcode, the references and the sending date are not kept.
- No public number is known, so the found reply is synthetic, in the layout of City Express's
  fragment, and no rule offers Express One Montenegro.

## Links

Its tracker takes numbers only through the page's form, so no address opens one shipment.

## Testing

Set `EXPRESS_ONE_ME_TRACKING_NUMBER` outside the repository for a found shipment and run
`npm run test:carriers:live -- carriers/express-one-me`. The not-found check asks an invented
number, or `EXPRESS_ONE_ME_UNKNOWN_NUMBER` when set.
