# Brink Transport

Brink Transport ApS is a Danish national haulier in Kolding, with terminals in Viborg and Brøndby,
for same-day, day-to-day and night distribution, parcels, and domestic and export freight. Its site
is brinktransport.dk.

## How it works

Brink Transport's Opter Track & Trace page at `brinkdk.opter.cloud` is read by the shared Opter
reader described in [Cargobus's README](../cargobus/README.md):

1. `direct`: `GET /tt/api/internal/<number>`, the page's own request, which answers JSON without a
   session or key.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

An empty `SearchResults` without an `UnknownSearchResult` is the page's answer for a number it does
not know.

## Notes

- Brink Transport's page declares day-first dates. Times are read in that layout and Opter's
  documented year-first one, and any other layout is a schema failure. Rows keep their wall clocks
  with no instant.
- Binding, staging, the signatory and the fields left out are the shared reader's, as Cargobus's
  README describes.

## Limitations

- The found layout is read from Opter's client code; no found reply has been seen. The live check
  covers the request and the not-found answer.

## Numbers

The public example in [numbers.json](numbers.json) is thirteen digits; the tracker does not find it.
Thirteen bare digits fit many carriers' numbers, so there is no rule and detection never offers the
carrier. The tests use made-up numbers.

## Links

`/tt?keyword=<number>` on `brinkdk.opter.cloud` opens one parcel. Opter hosts many carriers, so only
Brink Transport's subdomain is read.

## Testing

`BRINK_TRANSPORT_TRACKING_NUMBER=… BRINK_TRANSPORT_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/brink-transport`
