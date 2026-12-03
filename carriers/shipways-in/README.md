# ShipWays

ShipWays, run by Shipways Supply Chain in Delhi, books international shipments from India for
businesses and online sellers with partner carriers and tracks them on its own page. Shipway
(shipway.com), an Indian tracking software company, is a different business.

## Numbers

Its tracker takes a ShipWays tracking number or order ID, up to 100 characters. No public page shows
one, so there is no detection rule; the adapter takes 4 to 60 letters, digits, dashes and
underscores with at least one digit.

## How it works

The tracking page asks `app.shipways.in/api/tracking/<number>` without a session and draws the JSON
reply: the shipment's own tracking number, its service, and its scans oldest first, each with
wording, a stage label, a location and a date. The adapter asks the same URL. An order ID returns the
shipment's tracking number as its canonical number.

A number the tracker does not hold gets HTTP 404 with a JSON message; any other 404 means the
tracker moved and is reported as a transport failure. A shipment without scans is listed without
history.

Scans carry no codes, so the shared wording rules stage them by their wording, then by their stage
label. A date that states an offset keeps it; one without is a wall clock. A date marked `RECEIVED`
is when ShipWays received the update, not when it was scanned; the page says so beside it, and the
adapter keeps it as the scan's time.

## Limitations

No public number is known, so the found fixture is synthetic, built from the layout the page's
script reads; the not-found fixture is the tracker's reply.

## Links

The tracker on `shipways.in/track` and `app.shipways.in/track` looks up the number in its `awb`,
`tracking` or `order` parameter on load, and its copy-link button gives `?awb=<number>`. The library
reads the number from those parameters.

## Testing

```sh
SHIPWAYS_TRACKING_NUMBER=<number> npx vitest run --config vitest.carriers-live.config.ts carriers/shipways-in
```

`SHIPWAYS_UNKNOWN_NUMBER` replaces the unknown number the not-found test asks.
