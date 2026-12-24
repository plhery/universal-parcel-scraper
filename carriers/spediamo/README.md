# Spediamo

Spediamo, run by Salesteam in Milan, is a shipping service for businesses and private senders. It books shipments
with partner couriers, and its tracker finds a shipment by its own code or the courier's waybill.

## Numbers

Its own code is a letter and twelve digits, which its pages show in four hyphenated groups; its support form gives
one as its example. The adapter takes that code only, with or without hyphens, and refuses the couriers' waybills,
which their own carriers track. The code shares its shape with other carriers' references, so there is no rule.

## How it works

1. `direct`: one GET, as the tracking page at `https://spediamo.it/ext/tracking` sends it, with no key, cookie or
   CAPTCHA: the hyphenated code as `code` to `https://api.spediamo.it/v1/shipments/tracking`. The tracker does not
   find a code without its hyphens.
2. `retry`: one more try when a request fails to reach the tracker or hangs.

A shipment the tracker holds answers HTTP 200 with the code, the shipment's status, the courier it is booked with,
the courier's waybill, the collection's dates and the scans newest first. A code it does not hold answers HTTP 404
with its own `Not Found` body; any other HTTP 404 is an unknown route, which is an unavailable tracker. A reply
for another code is inconclusive.

## Notes

- Scans are dated by day, as the page shows them. A time is read when the reply gives one. The page lists scans
  without a day as undated, and they are left out.
- The shipment's stage is its status, the page's headline; a status the map does not know falls back to the newest
  staged scan. A scan is staged by its status code, else by its wording.
- The courier is handed the shipment under its waybill where the catalog tracks that courier's own waybills: SDA,
  Nexive and Poste Italiane to Poste Italiane, BRT, UPS and FedEx, and GLS and TNT to their Italian networks for a
  shipment within Italy. The DHL key does not say which DHL network carries the shipment, so it has no hand-off.

- The reply gives the day the delivery is expected, which the page does not show. It is read until a scan is newer than
  that day, and not on a parcel delivered or on its way back.

## Limitations

- The scans' explanations, the collection's booking code and dates, the delivery date and the service point are not
  read.

## Links

`spediamo.it/ext/tracking?code=<code>` opens one shipment; the page searches on load.

## Testing

Set `SPEDIAMO_TRACKING_NUMBER` (and `SPEDIAMO_UNKNOWN_NUMBER` for the not-found answer) outside the repository and
run `npm run test:carriers:live -- carriers/spediamo`.
