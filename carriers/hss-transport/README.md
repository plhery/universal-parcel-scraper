# HSS Transport

HSS Transport is a carrier in Sandvika that runs distribution, crane trucks, express, special
transport and courier vans, and brokers freight. Its sister company is HSS Kran og Spesialtransport.

## How it works

HSS Transport's Opter Track & Trace page lives at `hssno.opter.cloud`, read by the shared Opter
reader described in [Cargobus's README](../cargobus/README.md):

1. `direct`: `GET /tt/api/internal/<number>`, the page's own request, which answers JSON without a
   session or key.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

An empty `SearchResults` without an `UnknownSearchResult` is the page's answer for a number it does
not know.

## Notes

- HSS Transport's page declares day-first dates; times in that layout or Opter's documented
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

No public page shows an HSS Transport number, so there is no rule and detection never offers the
carrier. The tests use made-up numbers.

## Links

`/TT?keyword=<number>` on `hssno.opter.cloud` opens one parcel. Opter hosts many carriers, so only
HSS Transport's subdomain is read.

## Testing

`HSS_TRANSPORT_TRACKING_NUMBER=… HSS_TRANSPORT_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/hss-transport`
