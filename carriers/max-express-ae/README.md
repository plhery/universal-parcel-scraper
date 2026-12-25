# MAX Express

Tracks shipments of MAX Express Courier Services, a courier based in Al Qusais, Dubai, on its own
tracking page. It collects and delivers documents and parcels within the UAE, including same-day,
cash-on-delivery and cheque collection work, and sends shipments abroad. Its site is maxexuae.com.

## How it works

1. `direct`: `POST https://maxexuae.com/tracking/` with `trackno={number}`, as the page's form sends
   it. It needs no cookie, key or CAPTCHA.
2. `retry`: the same post once more when MAX Express cannot be reached.

- The site is TSS Smart's courier build, read by the shared reader in
  [FyNEX's tssSmart.ts](../fynex/tssSmart.ts), with MAX Express's host, number layout and status
  map. The page renders its answer on the server; the adapter keeps a panel only when it names the
  number asked.
- For a number it does not know, the panel says "Invalid airwaybill or booking number", read as not
  found. An empty panel, a bot check, a 401 or 403, a 503, a redirect or another page is never read
  as not found.

## Notes

- No public MAX Express number is known, so the found fixture is synthetic: the build's layout as
  FyNEX's tracker returns it. The live check covers the request and the not-found answer.
- Scans are staged by their whole wording; the recorded wordings are FyNEX's on the same build.
  Clocks are wall clocks without an offset, kept local.
- The name after a delivery scan's "Received By" is cut from its wording and read as `signed_by`. The
  destination's country, the shipment type and the weight are read; the origin, the pieces and the
  progress rail are not.

## Numbers

Its tracking page takes a tracking, reference or booking number, and the box on its home page an
air waybill number. No public page shows one, so there is no rule. The adapter takes 5 to 30
letters and digits.

## Links

The tracking page also reads the number from its `trackno` parameter.

## Testing

```sh
MAX_EXPRESS_TRACKING_NUMBER=… npm run test:carriers:live -- carriers/max-express-ae
```

`MAX_EXPRESS_UNKNOWN_NUMBER` replaces the invented number.
