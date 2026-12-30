# Intereuropa

Intereuropa is a Slovenian logistics group with groupage networks in Slovenia, Croatia, Serbia and Bosnia and
Herzegovina. Pošta Slovenije owns most of it but tracks its own items on its own tracker; Intereuropa's shipments and
numbers are separate.

## How it works

1. `direct`: one `GET https://orders.intereuropa.si/ietracking/GetPaketInfo.aspx?Input={number}&Input2=&Action=`, as the
   older tracking form that the Croatian site links sends it, with no cookie, token or CAPTCHA.
2. `retry`: one more request when the first fails to reach the page or hangs. The first gets half of the budget.

## Notes

- The page writes back the number it answered for, which must be the number asked.
- It words the statuses in Croatian, and the adapter shows each in English (`statuses.json`), with the page's own words
  in `original_description`.
- The delivery has come as `TAVLJENO#EN#DELIVERED`, a status in two languages whose first is cut at its start. Of such a
  text the English is read and shown.
- A status the map does not know is shown in the page's own words, without a stage, and the history is marked as not
  whole, so the universal providers are asked too: it could be the delivery. Add each new wording to `statuses.json`
  once an order shows what it means.
- Times are on the clock that all four countries share.
- An order without a status still lists its pieces' barcodes: the order is known and has no history yet. A number with
  neither is not found.
- The weight is taken when every status gives the same one.

## Limitations

- The page can hold an order without the statuses the main tracker shows for it, as it does the public Slovenian orders in
  `numbers.json`.
- The main tracker, `www.intereuropa.si/si/tracking`, is not read: its form opens reCAPTCHA before it answers.
- The pieces, cash on delivery and sender's code are not read, nor the service and the delivery term, which have only
  come back as dashes. No proof of delivery or names.

## Numbers

An order number is `NR`, the country it was taken in and nine digits. `intereuropa-1` claims `NRSI`, which archived
lookups on the Slovenian tracker show, and `NRHR`, which [17TRACK's page](https://www.17track.net/en/carriers/intereuropa)
gives as Intereuropa's format, with high confidence; no other carrier's corpus or rule has them. The adapter takes any
two letters after `NR` for a parcel already filed under Intereuropa.

The main tracker also finds a shipment by the barcode on each of its pieces. Those are SSCCs that carry the sender's GS1
company prefix, so no rule claims them, and the older form finds nothing under them. Nor does it take the container and
air waybill numbers the main tracker accepts, which belong to shipping lines and airlines.

## Links

`www.intereuropa.si/si/tracking?pg=tracking&code={number}` opens the main tracker with the number filled in, which it
looks up once its reCAPTCHA passes. `orders.intereuropa.si/ietracking/GetPaketInfo.aspx?Input={number}` shows the order
on the older page at once, but an empty page for an order without a status, so the first is the link readers get.

## Testing

Set `INTEREUROPA_TRACKING_NUMBER` outside the repository for a current order and run
`npm run test:carriers:live -- carriers/intereuropa`. The public order in `numbers.json` checks that an order without a
status is told from an unknown one.
