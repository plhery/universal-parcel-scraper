# A-1 Delivery

A-1 Delivery is a Houston courier for same-day and time-critical deliveries from Houston and New
Orleans, in cars up to tractor-trailers. Its site, a1delivery.com, links its self-service portal to
`a1delivery.dsapp.io`, and the tracker's logo is A-1 Delivery's.

## How it works

Its tracker is its account on Dispatch Science, a dispatch platform that gives each courier its own
host. The shared reader in [Délivro's dispatchscience.ts](../delivro/dispatchscience.ts), described
in [Délivro's README](../delivro/README.md), reads `a1delivery.dsapp.io`:

1. `direct`: `GET https://a1delivery.dsapp.io/api/v1/orders/tracking/<order id>`, the request the
   tracking page's script makes, in English and without a session or token.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs.

The reply repeats the order id and is kept only for that id. An order id the host holds nothing for
gets HTTP 404 with the platform's bare problem document, read as not found. A 404 without that
document or a redirect is a moved tracker, and a refusal or a browser check is a challenge.

## Notes

- Checkpoint wordings and order codes are the platform's, staged by its map in [Délivro's
  status.ts](../delivro/status.ts). Instants keep the offset the reply states.

## Limitations

- No order id from A-1 Delivery is public. The found layout is read from Délivro's, and the live
  check covers the request and the not-found answer.

## Numbers

No public page shows an order id from A-1 Delivery, so there is no rule. The adapter takes 6 to 40
letters and digits with at least one digit. Detection never offers the carrier: parcels reach it by
an explicit carrier or a link to its tracker.

## Links

`https://a1delivery.dsapp.io/customer/<order id>` opens one order, so the catalog links each order
there and reads such links.

## Testing

`npm run test:carriers:live -- carriers/a-1-delivery` asks for an invented order id and expects not
found. `A_1_DELIVERY_TRACKING_NUMBER` set outside the repository also reads an order's checkpoints,
and `A_1_DELIVERY_UNKNOWN_NUMBER` replaces the invented id.
