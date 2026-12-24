# National Delivery Systems

Tracks National Delivery Systems's shipments by its own number.

National Delivery Systems, Inc. (NDS) is a regional LTL, cartage and pool distribution carrier based
in Columbia, Maryland, with terminals along the East Coast. Its site is national-delivery.com.

## How it works

National Delivery Systems's trace is Trimble TruckMate's customer portal, TM4Web, at `ndsweb.tmwcloud.com`. The adapter
is the platform's ([tm4web.ts](../maritime-ontario/tm4web.ts)), which
[Maritime-Ontario](../maritime-ontario/README.md) also uses, with this carrier's host and trace form:

1. `direct`: the trace form's post to the bill viewer, which opens an anonymous session, then in it
   the trace, which answers the bill's id or `NO_RESULTS`, and the bill's details with its status
   history.
2. `retry`: the whole sequence once more, in a new session, after a request fails to reach the
   portal or hangs.

Its trace form asks for a bill of lading, an NDS bill number and a purchase order, in that order; the
adapter fills the bill number and sends the other two empty, as the form does. No account, key, CAPTCHA or browser is needed.

## Notes

- No National Delivery Systems shipment has been seen. The portal answers an unknown number with the platform's
  `NO_RESULTS`, which the shared reader reads as not found; a found bill is read in the layout
  Maritime-Ontario's gives, and the bill must carry the whole number asked. Its status codes have not
  been seen, so a code the shared wording rules read, as `DELIVERED`, takes their stage and the rest
  keep their code and description without one.
- The history states no time zone, so every row keeps its wall clock.

## Limitations

- No number shape is known, so the adapter takes up to ten letters and digits with a digit.
- Parties, addresses, signatures and the freight's details other than its weight are not kept.

## Numbers

No public page shows one of its bill numbers, so there is no rule and the corpus holds no sample. Detection never offers the carrier: parcels reach it by an explicit carrier or a
universal provider's carrier name.

## Links

The trace form posts the number, so no address opens one shipment and the library reads no link.

## Testing

Set `NATIONAL_DELIVERY_SYSTEMS_TRACKING_NUMBER` (and `NATIONAL_DELIVERY_SYSTEMS_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/national-delivery-systems`.
