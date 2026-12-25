# Trendyol Express

Reads the domestic shipment timeline from Trendyol Express's public cargo tracker through
the optional TRAWL browser service.

## Retrieval

The `trawl` step asks the lookup that the tracker's page makes for the number in its address,
`apigw.trendyol.com/delivery-cargo-tracking-bff/api/track?trackingNumber={number}`. Cloudflare refuses a plain
request to it, so the browser service asks: over HTTP first, in a browser where Cloudflare wants one.
The result must repeat the whole requested shipment number as its delivery number, not as its separate
marketplace order reference. Only an HTTP 404 in the lookup's own words is a missing shipment.

The rendered page is not read, because it prints each scan on the clock of the browser that opened it, without
saying which. The reply dates scans in epoch milliseconds, and the adapter gives them on Istanbul's clock.

A scan's facility and a delivery's acknowledgement follow its label in brackets, as the page shows them, and the
acknowledgement of the delivery is read as who took the parcel. The recipient and the delivery address are read
where the page shows them: for a parcel on its way to a recipient. The steps of the progress rail are still to
come and don't stage the shipment.

The estimated delivery day is the expected delivery until the parcel is delivered, its return begins, the day
passes or its round misses. For a parcel the recipient fetches at a branch it is the day it gets there, so it
is left out.

## Recognition

Shipment numbers are sixteen digits, from 101 or 733 in the public samples. Other carriers print
sixteen digits too, so the rules are `servedCountryLookupsOnly`: only a lookup from Turkey asks
Trendyol Express. No other carrier's number seen starts with 733, so that rule is `preferred` and
lists Trendyol Express first. No HTTP recognition is offered; browser recognition makes the same
lookup.

## Limitations

The adapter reads shipment numbers rather than marketplace order references or opaque
tracking keys. It keeps no seller or action controls. Enabled universal providers
remain available when browser verification prevents retrieval.

## Testing

`npm run test:carriers:live -- carriers/trendyol-express`, with `FLARESOLVERR_URL` and
`TRENDYOL_EXPRESS_TRACKING_NUMBER` set outside the repository. An optional
`TRENDYOL_EXPRESS_UNKNOWN_NUMBER` checks the answer for a number it does not hold.
