# Quick Transport

Quick Transport is a Norwegian carrier in Bryne, Rogaland, with its own terminal for
temperature-controlled transfer and storage. It runs everything from courier vans to semitrailers on
long-haul routes across Norway, ADR transport included, around the clock.

## How it works

Quick Transport's Opter Track & Trace page lives at `quickno.opter.cloud`, read by the shared Opter
reader described in [Cargobus's README](../cargobus/README.md):

1. `direct`: `GET /tt/api/internal/<number>`, the page's own request, which answers JSON without a
   session or key.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

An empty `SearchResults` without an `UnknownSearchResult` is the page's answer for a number it does
not know.

## Notes

- Quick Transport's page declares day-first dates; times in that layout or Opter's documented
  year-first one are read, and any other layout is a schema failure. Rows keep their wall clocks
  with no instant.
- The page lives at `/TT`; the server's paths ignore case, so the reader's `/tt/api/internal/`
  request reaches it.
- Binding, staging, the signatory and the fields left out are the shared reader's, as Cargobus's
  README describes.

## Limitations

- The found layout is read from Opter's client code; no found reply has been seen. The live check
  covers the request and the not-found answer.

## Numbers

No public page shows a Quick Transport number, so there is no rule and detection never offers the
carrier. The tests use made-up numbers.

## Links

`/TT?keyword=<number>` on `quickno.opter.cloud` opens one parcel. Opter hosts many carriers, so only
Quick Transport's subdomain is read.

## Testing

`QUICK_TRANSPORT_TRACKING_NUMBER=… QUICK_TRANSPORT_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/quick-transport`
