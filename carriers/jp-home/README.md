# JP HOME

JP HOME is the Jacky Perrenot group's home delivery of bulky goods in France, Belgium and
Luxembourg. It took over Agediss, AB Home and VIR by JP. [Tamdis](../tamdis/README.md) and
[ArrowXL](../arrow-xl/README.md) keep their own entries.

## How it works

1. `direct`: one `POST https://jphome.eu/wp-json/jph/v1/tracking` of `reference` and `zipcode`, the request the
   form on the tracking page makes. No session, key or CAPTCHA is needed.
2. `retry`: one more read after a network failure or a timeout. The first gets half of the budget.

- Every lookup needs the delivery postcode, but a parcel can be added without one. Without it the adapter makes no
  request and reports `input_required`, and enabled universal providers answer instead.
- An unknown number and a wrong postcode both get `not_found` with HTTP 404. That answer does not show the order is
  missing, so it is `indeterminate` (`portal_not_found`).
- The reply must name the number asked, as its own reference or the additional one. A shop's order number can stand
  behind the shop's name in one of them, so a reference may also end with the number asked, or the number with it.
- There is no recognition, since every lookup needs the postcode.

## Notes

- The reply is read as the page's own script (`view.js` of its `jph-delivery-tracking` plugin) reads it. The script
  tells an order's stage from its marks and status, and a scan's from the family its code opens with or holds. It
  shows no list of the codes, so a scan outside those families keeps its wording without a stage.
- A scan with a delivery's code is a delivery only when the order's own status says it is done, and then
  only the newest of them.
- An order can be a collection, whose end is the goods taken over, not delivered.
- The appointment is the estimate until the order is delivered or stopped. A time without an offset is on the clock
  France, Belgium and Luxembourg share.
- The reply also holds the proof of delivery and the order's id, with which the page moves the appointment. The
  adapter reads neither.

## Numbers

Recipients quote the shop's order number or eight- and nine-digit counters, lengths many carriers share, so no rule
names JP HOME. `IKEA` and nine digits is an IKEA order's number, and IKEA delivers with other carriers too.

## Limitations

- No place, weight or depot.

## Links

The tracking page opens an order when its address holds both the number (`reference`) and the postcode (`zipcode`),
and writes both there after a search. With the number alone it shows its empty form, so the official link names the
order only when the postcode is known. Agediss's former tracker kept the number in the path.

The day's SMS links to a live map at `delivery.jphome.eu` under an id of its own, which no link rule reads.

## Testing

`npm run test:carriers:live -- carriers/jp-home` checks that the service answers an order of another carrier as
inconclusive. With `JP_HOME_TRACKING_NUMBER` and `JP_HOME_POSTCODE` it reads that order.
