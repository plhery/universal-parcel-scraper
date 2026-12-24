# RR Express

RR Express is a Singapore islandwide courier, formerly TCK Express. The company kept its
registration and its tracker when it took the new name. Its tracker is a GETOnline page that
Frontier Force hosts for it under the member id `stid=rr`. Tracked through that page.

## How it works

1. `direct`: one `GET https://tracking.frontierforce.com/go/plm-tracking?stid=rr&cn={number}`.
   It needs no cookie, token, key or browser. The server writes the history into the page's
   script, newest first: for each scan the number, the event's wording and number, its location
   and its clock.
2. `retry`: one more attempt after a network failure.

- The page and its parser are the ones SkyNet Worldwide Express and SkyQuick use, shared in
  [`getonline.ts`](../skynet-worldwide/getonline.ts).
- An unknown number gets the page's "No tracking found" notice. A 404 or a redirect is a moved
  route, an empty page is inconclusive and a firewall page is a challenge.
- Every scan must name the number asked.
- Recognition makes the same request.

## Notes

- `stid` picks RR's records and wordings. RR also delivers for other members of SkyNet's network,
  and its page then shows part of the history: the sample's shows RR's delivery rounds and ends
  with the parcel's return to SkyQuick, which delivered it.
- The tracker answers more than whole numbers, so the adapter sends only eight to twenty letters
  and digits, the shapes SkyNet's network prints.
- Each scan's clock is the station's wall clock to the minute, dated on Singapore's clock.
- The event number stages a scan. A return to the sending station is a movement, back to the courier RR
  had the parcel from, though it also fits a return to the sender.
- The service (`service_name`), the destination's town (`receiver_address`) and a delivery's masked
  signatory (`signed_by`) are read. The sender's reference is not kept.

## Limitations

- No ETA, weight or delivery time as an instant.

## Numbers

Lookups archived from the TCK Express tracker show ten-digit numbers, and the network's numbers
are bare digits too. They are printed by many carriers, so no rule claims them and preflight does
not ask RR Express: a number reaches the adapter when the user, a link or a provider names the
carrier. The samples and their sources are in [`numbers.json`](numbers.json).

## Links

The site's tracking box opens `tracking.frontierforce.com/tracking.aspx?cn={number}&stid=rr`.
Frontier Force serves other couriers on the same host under other `stid` values, so the library
reads `cn` there only when `stid` is `rr`. Older lookups put the number in `cn` on
`tckexpress.com/trackresult.aspx`; that site is gone.

## Testing

`npm run test:carriers:live -- carriers/rr-express-sg`, with `RR_EXPRESS_SG_TRACKING_NUMBER` and
optionally `RR_EXPRESS_SG_UNKNOWN_NUMBER` set outside the repository.
