# LoadMaster

LoadMaster is a Norwegian carrier in Lillestrøm for general cargo and part loads, home and crane
deliveries, motorcycle transport and storage.

## How it works

The site's Sporing link opens LoadMaster's Opter Track & Trace page at `loadmasterno.opter.cloud`,
read by the shared Opter reader described in [Cargobus's README](../cargobus/README.md):

1. `direct`: `GET /tt/api/internal/<number>`, the page's own request, which answers JSON without a
   session or key.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

An empty `SearchResults` without an `UnknownSearchResult` is the page's answer for a number it does
not know.

## Notes

- LoadMaster's page declares day-first dates; times in that layout or Opter's documented year-first
  one are read, and any other layout is a schema failure. Rows keep their wall clocks with no
  instant.
- Binding, staging, the signatory and the fields left out are the shared reader's, as Cargobus's
  README describes.

## Limitations

- The found layout is read from Opter's client code; no found reply has been seen. The live check
  covers the request and the not-found answer.

## Numbers

No public page shows a LoadMaster number, so there is no rule and detection never offers the
carrier. The tests use made-up numbers.

## Links

`/tt?keyword=<number>` on `loadmasterno.opter.cloud` opens one parcel. Opter hosts many carriers, so
only LoadMaster's subdomain is read.

## Testing

`LOADMASTER_NO_TRACKING_NUMBER=… LOADMASTER_NO_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/loadmaster-no`
