# Groupe Guilbault

Tracks Groupe Guilbault's shipments by its own number.

Groupe Guilbault is a freight carrier from Quebec. Its site is groupeguilbault.com.

## How it works

Groupe Guilbault's trace is Trimble TruckMate's customer portal, TM4Web, at `grguweb.tmwcloud.com`. The adapter
is the platform's ([tm4web.ts](../maritime-ontario/tm4web.ts)), which
[Maritime-Ontario](../maritime-ontario/README.md) also uses, with this carrier's host and trace form:

1. `direct`: the trace form's post to the bill viewer, which opens an anonymous session, then in it
   the trace, which answers the bill's id or `NO_RESULTS`, and the bill's details with its status
   history.
2. `retry`: the whole sequence once more, in a new session, after a request fails to reach the
   portal or hangs.

Its trace form asks for an order number and a bill of lading, in that order; the adapter fills the
order number and sends the bill of lading empty, as the form does. No account, key, CAPTCHA or browser is needed.

## Notes

- No Groupe Guilbault shipment has been seen. The portal answers an unknown number with the platform's
  `NO_RESULTS`, which the shared reader reads as not found; a found bill is read in the layout
  Maritime-Ontario's gives, and the bill must carry the whole number asked. Its status codes have not
  been seen, so a code the shared wording rules read, as `DELIVERED`, takes their stage and the rest
  keep their code and description without one.
- The history states no time zone, so every row keeps its wall clock.

## Limitations

- No number shape is known, so the adapter takes up to ten letters and digits with a digit.
- Parties, addresses, signatures and the freight's details other than its weight are not kept.

## Numbers

The carrier's own web-order guide shows a six-digit invoice number as the number to search with,
which the trace does not hold. Six digits are shared by many carriers' references, so no rule
claims them, and no found reply has been seen. Detection never offers the carrier: parcels reach it by an explicit carrier or a
universal provider's carrier name.

## Links

The trace form posts the number, so no address opens one shipment and the library reads no link.

## Testing

Set `GROUPE_GUILBAULT_TRACKING_NUMBER` (and `GROUPE_GUILBAULT_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/groupe-guilbault`.
