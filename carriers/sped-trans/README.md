# Sped Trans

Sped Trans is a transport and forwarding company in Fredrikstad with customs clearance and a
terminal at Borg Havn, for general cargo, part loads, dangerous goods and courier vans.

## How it works

The site's Sporing link opens the Opter Track & Trace server of Sped Trans over HTTP; the adapter
and the catalog use its HTTPS address at `amp.andmork.com/opter`, read by the shared Opter reader
described in [Cargobus's README](../cargobus/README.md):

1. `direct`: `GET /opter/tt/api/internal/<number>`, the page's own request, which answers JSON
   without a session or key.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

An empty `SearchResults` without an `UnknownSearchResult` is the page's answer for a number it does
not know.

## Notes

- The page of Sped Trans declares day-first dates. Times in that layout and Opter's documented
  year-first one are read, and any other layout is a schema failure. Rows keep their wall clocks
  with no instant.
- Binding, staging, the signatory and the fields left out are the shared reader's, as Cargobus's
  README describes.

## Limitations

- The found layout is read from Opter's client code; no found reply has been seen. The live check
  covers the request and the not-found answer.

## Numbers

No public page shows a Sped Trans number, so there is no rule and detection never offers the
carrier. The tests use made-up numbers.

## Links

`/opter/tt?keyword=<number>` on `amp.andmork.com` opens one parcel.

## Testing

`SPED_TRANS_TRACKING_NUMBER=… SPED_TRANS_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/sped-trans`
