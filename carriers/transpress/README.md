# Transpress

Transpress shipments are tracked on its own tracker.

Transpress, Транспрес ООД of Bozhurishte, is a Bulgarian carrier of pallets, parcels and freight
across the country and, as Dachser's partner, to the rest of Europe. Its sister company Транспрес
Деливъри ЕООД carries courier items under its own terms on the same site and tracker.

## Numbers

The tracking form's example and court records show waybills of digits alone and of a shipper's
letters with digits. Other carriers issue numbers of those shapes, so there is no rule.

## How it works

The tracking page looks the number up on the server when it opens with `?track-number=`, without
a session or CAPTCHA, and writes the shipment into its script as `const TRACK`. The adapter opens
the English page and reads that object: the number looked up, whether the shipment is delivered,
and each step's code, instant, wording and depot. A lookup that fails to reach the tracker or hangs
gets one more try.

- A `TRACK` without steps, which the page words "Shipment № … was not found", is a number the
  tracker does not hold: not found.
- A `TRACK` for another number is inconclusive. HTTP 429 is a rate limit, and another HTTP answer
  an unavailable tracker.

## Notes

- The English page words the steps in English; `statuses.json` records each code with its English
  and Bulgarian wording and its stage. A code it does not list is staged by its wording.
- A step's `ts` is an instant, which the page shows on the visitor's clock. A step without one
  keeps its Sofia date and time as a wall clock.
- When the shipment is delivered, the page reads its last step as the delivery, and so does the
  adapter.
- A step's note, which the page shows in place of the depot, can name the courier of the delivery
  round after their staff number: the scan keeps the depot, and the name is `courier_name` while the
  shipment is on its round and once it is delivered. The route map's points are left out.
- The found reply is the tracker's answer for the tracking form's own example, with the courier's
  name replaced.

## Links

The tracking page's own form sends the number as `track-number` on the Bulgarian or English page,
so `transpress.bg/bg/prosledjavane?track-number={number}` opens one shipment, and a pasted link of
either language names Transpress.

## Testing

Set `TRANSPRESS_TRACKING_NUMBER` outside the repository for a found shipment and run
`npm run test:carriers:live -- carriers/transpress`. The not-found check asks an invented number,
or `TRANSPRESS_UNKNOWN_NUMBER` when set.
