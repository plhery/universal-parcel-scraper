# Trans Express

Trans Express is a Sri Lankan courier in Colombo that delivers across the island and collects cash
on delivery.

## Numbers

Its tracker takes a waybill ID of 8 or 9 digits, for cash-on-delivery or domestic parcels. No public
page shows a Trans Express number, and the shape is shared with many carriers, so there is no
detection rule.

## How it works

The tracking page asks one of two services without a session, by the kind of parcel the visitor
picks: `api.transexpress.lk/api/v1/tracking?waybill_id=<number>` for cash-on-delivery parcels and
`domestic.transexpress.lk/order-tracking?waybill_id=<number>` for domestic ones. The adapter asks the
cash-on-delivery service first and the domestic one when the first names the waybill invalid. Both
name an unknown waybill invalid, the first with HTTP 422 and the second with HTTP 200, so a waybill
neither holds is not found.

Rows carry wording without codes; the shared wording rules stage them. A row without a status is
skipped. Times are wall clocks in Sri Lanka.

The adapter keeps each row's status and time. It drops the customer, the client, the order details
and the remarks, which can name people.

## Limitations

No public number is known. The cash-on-delivery fixture is synthetic, in the layout that service
answers; the domestic one follows the layout the page's script reads. The not-found fixtures are the
services' replies.

## Links

The tracker reads no number from its address, so there are no tracking links.

## Testing

```sh
TRANS_EXPRESS_TRACKING_NUMBER=<number> npx vitest run --config vitest.carriers-live.config.ts carriers/trans-express-lk
```

`TRANS_EXPRESS_UNKNOWN_NUMBER` replaces the unknown waybill the not-found test asks.
