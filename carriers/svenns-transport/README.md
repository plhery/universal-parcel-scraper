# Svenns Transport

Svenns Transport is a Bodø carrier for transport and storage, express, import and export, and
moving.

## How it works

The site's Sporing link opens Svenns Transport's Opter Track & Trace page at `svennsno.opter.cloud`,
read by the shared Opter reader described in [Cargobus's README](../cargobus/README.md):

1. `direct`: `GET /tt/api/internal/<number>`, the page's own request, which answers JSON without a
   session or key.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

An empty `SearchResults` without an `UnknownSearchResult` is the page's answer for a number it does
not know.

## Notes

- Svenns Transport's page declares day-first dates; times in that layout or Opter's documented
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

No public page shows a Svenns Transport number, so there is no rule and detection never offers the
carrier. The tests use made-up numbers.

## Links

`/TT?keyword=<number>` on `svennsno.opter.cloud` opens one parcel. Opter hosts many carriers, so
only Svenns Transport's subdomain is read.

## Testing

`SVENNS_TRANSPORT_TRACKING_NUMBER=… SVENNS_TRANSPORT_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/svenns-transport`
