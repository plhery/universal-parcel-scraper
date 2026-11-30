# Kurér

Kurér is a carrier in Kongsvinger with tailored transport and fixed freight routes over much of
Eastern Norway, reaching Halden, Hokksund and Lillehammer.

## How it works

The site's Spor din sending link opens Kurér's own Opter Track & Trace server at
`opter.kurer.no/opter`, read by the shared Opter reader described in
[Cargobus's README](../cargobus/README.md):

1. `direct`: `GET /opter/tt/api/internal/<number>`, the page's own request, which answers JSON
   without a session or key.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

An empty `SearchResults` without an `UnknownSearchResult` is the page's answer for a number it does
not know.

## Notes

- Kurér's page declares year-first dates, the layout Opter documents, and times in any other layout
  are a schema failure. Rows keep their wall clocks with no instant.
- Binding, staging, the signatory and the fields left out are the shared reader's, as Cargobus's
  README describes.

## Limitations

- The found layout is read from Opter's client code; no found reply has been seen. The live check
  covers the request and the not-found answer.

## Numbers

No public page shows a Kurér number, so there is no rule and detection never offers the carrier.
The tests use made-up numbers.

## Links

`/opter/tt?keyword=<number>` on `opter.kurer.no` opens one parcel.

## Testing

`KURER_AS_TRACKING_NUMBER=… KURER_AS_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/kurer-as`
