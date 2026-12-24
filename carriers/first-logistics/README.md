# First Logistics

First Logistics (PT. Synergy First Logistics) is an Indonesian domestic courier based in Tangerang,
founded in 2007. It runs its own trace page at firstlogistics.co.id.

## Numbers

No public page shows a First Logistics waybill, which its trace page calls a HAWB number, so
there is no detection rule; the adapter takes 5 to 30 letters, digits and dashes with at least one
digit.

## How it works

The trace page's script asks `/fprocess/trace.php?trc=<number>` without a session and draws the
JSON reply: the shipment's details, the consignee with the latest status, and its rows newest
first, each with a status, a date and time, a city and who received it. A number it does not hold
gets an `Error` saying the shipment was not found; another `Error` is an unanswered lookup. The
adapter asks the same address.

The script picks each row's icon by the first of six Indonesian wordings its status contains, from
delivered to data received; the adapter stages rows the same way. A row that negates its wording,
such as a failed delivery, and other wordings go to the shared wording rules. Times are wall clocks
at the scanning city: Indonesia spans three zones and the reply names none.

The adapter keeps each row's status, time and city, the service, the shipper, the consignee with
their address, who received a delivered shipment, and the estimate while it is on its way. It drops
the sender's contact, the delivery photo, the messages and the weight, which the page shows without
its unit.

## Limitations

No public number is known, so the found fixture is synthetic, built from the layout the page's
script reads; its date format is a guess, and an unexpected one is reported as a changed reply. The
not-found fixture is the endpoint's reply.

## Links

The trace page reads no number from its address, so no address opens one shipment and the
library reads no link.

## Testing

```sh
FIRST_LOGISTICS_TRACKING_NUMBER=<number> npx vitest run --config vitest.carriers-live.config.ts carriers/first-logistics
```

`FIRST_LOGISTICS_UNKNOWN_NUMBER` replaces the unknown number the not-found test asks.
