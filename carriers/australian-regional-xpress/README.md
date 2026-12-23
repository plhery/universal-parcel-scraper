# Australian Regional Xpress

Australian Regional Xpress, ARX for short, delivers parcels in regional Australia. The adapter reads the tracking form of
its own site, arxp.com.au.

17TRACK, AfterShip, ParcelsApp and TrackingMore list it as Australian Regional Xpress Pty Ltd, ARX and Australian Regional Express.

## Numbers

The tracking form gave as its example `ARX` followed by ten digits, which `australian-regional-xpress-1` claims.
The prefix is the carrier's own short name and no other carrier prints the layout, so the rule is high confidence.
The form takes other numbers too, so the adapter asks for one when the carrier is chosen.

## Retrieval

The form sends its numbers as a JSON list in a `PUT` to `/v1/jpd/api/arx/trackParcels` on the same host, without an
account. The reply has one entry for each parcel ARX holds, under its `articleId`, with its scans: a wording, a time, a
code and sometimes a place. The page shows the wording and the time only.

A number ARX does not hold has no entry, so an empty list is not found. An entry under another number is refused.

The times carry no offset. They are read on Sydney's clock, which matches the instant a tracking site gives for the same scan.

## Statuses

The site lists neither its wordings nor its codes. A wording the map does not hold falls to the shared wording rules, and
the code is kept beside it.

## Limitations

The page has no address for one parcel, so the catalog links its form. No public page shows a number in use, so the
fixture with a history is synthetic.

## Testing

```sh
ARX_TRACKING_NUMBER=<number> npx vitest run --config vitest.carriers-live.config.ts carriers/australian-regional-xpress/adapter.live.test.ts
```
