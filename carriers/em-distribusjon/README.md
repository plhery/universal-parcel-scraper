# EM Distribusjon

EM Distribusjon is a carrier in Bygstad, Sunnfjord, with courier vans, express freight, fixed routes
and early-morning deliveries.

## How it works

The site's Kunde web link opens EM Distribusjon's Opter pages at `emdno.opter.cloud`, whose
Track & Trace page is read by the shared Opter reader described in
[Cargobus's README](../cargobus/README.md):

1. `direct`: `GET /tt/api/internal/<number>`, the page's own request, which answers JSON without a
   session or key.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

An empty `SearchResults` without an `UnknownSearchResult` is the page's answer for a number it does
not know.

## Notes

- EM Distribusjon's page declares day-first dates. Times are read in that layout and Opter's
  documented year-first one, and any other layout is a schema failure. Rows keep their wall clocks
  with no instant.
- Binding, staging, the signatory and the fields left out are the shared reader's, as Cargobus's
  README describes.

## Limitations

- The found layout is read from Opter's client code; no found reply has been seen. The live check
  covers the request and the not-found answer.

## Numbers

No public page shows an EM Distribusjon number, so there is no rule and detection never offers the
carrier. The tests use made-up numbers.

## Links

`/tt?keyword=<number>` on `emdno.opter.cloud` opens one parcel. Opter hosts many carriers, so only
EM Distribusjon's subdomain is read.

## Testing

`EM_DISTRIBUSJON_TRACKING_NUMBER=… EM_DISTRIBUSJON_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/em-distribusjon`
