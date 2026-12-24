# ECOMCARE

Tracks ECOMCARE freight shipments by the tracking code on the order.

ECOMCARE (ecom.care) is a Shenzhen and Hong Kong sourcing, inspection and logistics firm that ships
marketplace sellers' cargo from Chinese suppliers to Amazon FBA and other warehouses by sea, air, rail,
road or express. It issues a tracking code when a quote is confirmed and runs its own tracking page.

## How it works

The page `ecom.care/track/<code>` asks an open JSON lookup, and the adapter asks it the same way:

1. `direct`: one GET of `ecom.care/api/tracking/<code>`.
2. `retry`: the same request once more when the first fails to reach the tracker or hangs.

The record must repeat the requested code. HTTP 404 with the code `NOT_FOUND` reads as not found;
`RATE_LIMITED` and `UNAVAILABLE`, other errors, redirects and HTML pages never do.

## Notes

- Codes are `EC-` and two groups of five letters and digits, without the ones that read alike, as the
  page's script checks them. The adapter adds the dashes when they are missing.
- The answer joins the journey's stages that are done or under way (confirmed, pickup, warehouse,
  transit, last mile, delivered), each on its own time, with the activity rows. ECOMCARE's own rows and
  the delivery carrier's relayed scans are staged by the shared wording rules; the record's status code
  sets the current stage, and `cancelled` keeps none.
- A time with an offset is kept as an instant; one without keeps its wall clock.
- The delivery estimate is kept until delivery, with its first day when it is a range.
- No ECOMCARE shipment has been seen; the found layout is the one the page's script reads, and the
  fixture for it is invented.

## Limitations

- The route, the map, the cargo's volume and the delivery carrier's own tracking numbers are not
  kept; those numbers belong to carriers the record does not name. A carton's size is kept only for a
  cargo of one carton.

## Numbers

No public page shows one of its codes, so there is no rule and the corpus holds no sample. Detection
never offers the carrier: parcels reach it by an explicit carrier, a tracking link or a universal
provider's carrier name.

## Links

The tracking page names the code in its path, `ecom.care/track/<code>`.

## Testing

Set `ECOM_CARE_TRACKING_NUMBER` (and `ECOM_CARE_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/ecom-care`.
