# LYMANS Courier Logistic

LYMANS Courier Logistic is the express courier and logistics brand of Lymans Technologies Sdn Bhd, a
Malaysian company on the MCMC's register of courier licensees. Its site is lymans.com.my. It runs its
stations on GETOnline, the courier software Frontier Force hosts: the site's station login opens
GETOnline under the member id `stid=lymans`, and Frontier Force's public tracking page answers for that
id. Tracked through that page.

## How it works

1. `direct`: one `GET https://tracking.frontierforce.com/go/plm-tracking?stid=lymans&cn={number}`.
   It needs no cookie, token, key or browser. The server writes the history into the page's
   script: for each scan the number, the event's wording and number, its location and its clock.
2. `retry`: one more attempt after a network failure.

- The page and its parser are the ones SkyNet Worldwide Express, SkyQuick, RR Express and Cristao
  use, shared in [`getonline.ts`](../skynet-worldwide/getonline.ts).
- An unknown number gets the page's "No tracking found" notice. A 404 or a redirect is a moved
  route (an id the network does not know redirects to an error page), an empty page is
  inconclusive and a firewall page is a challenge.
- Every scan must name the number asked.
- Recognition makes the same request.

## Notes

- `stid` picks LYMANS's records: another member's number gets the notice for an unknown one.
- No public number shows a history under LYMANS's id. The event numbers are the GETOnline
  network's, the same for SkyNet, DPEX, SkyQuick and RR Express wherever they meet, so the scans
  are staged by SkyNet's map; an event number it does not know falls to the wording rules.
- The tracker answers more than whole numbers, so the adapter sends only eight to twenty letters
  and digits.
- Each scan's clock is the station's wall clock to the minute, with no zone. A scan in a country
  with one clock is dated on it; a scan in a country with several zones stays `local_time`.
- The service (`service_name`), the destination's town (`receiver_address`) and a delivery's masked
  signatory (`signed_by`) are read. The sender's reference is not kept.
- LYMANS's reply for an unknown number is the same markup as RR Express's, so the tests read RR
  Express's fixtures.

## Limitations

- No ETA, weight or delivery time as an instant.
- The parser has not seen a LYMANS history.

## Numbers

Its tracker takes shipment numbers. No public page shows one, so there is no rule.

## Links

The tracker opens one shipment at `tracking.frontierforce.com/go/plm-tracking` with the number in
`cn` and `stid=lymans`. On that host the library reads `cn` only when `stid` is `lymans`.

## Testing

`npm run test:carriers:live -- carriers/lymans` checks a made-up number's not-found answer.
`LYMANS_TRACKING_NUMBER`, set outside the repository, adds the found case, and
`LYMANS_UNKNOWN_NUMBER` replaces the made-up number.
