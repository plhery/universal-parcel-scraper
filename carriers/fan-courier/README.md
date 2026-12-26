# FAN Courier

Romanian FAN Courier parcels, FANbox ones included, through the anonymous lookup of FAN
Courier's own AWB tracker.

## How it works

1. `direct`: a POST of the form the tracking page sends, `action=get_awb`, the AWB and
   `lang=en-US`, to `https://www.fancourier.ro/limit-tracking.php`. The JSON reply carries
   every event with its code, wording, town and wall clock. No cookie, nonce, account or
   CAPTCHA is needed: the page loads reCAPTCHA keys, but its tracking lookup sends no
   token.

## Numbers

Every AWB found has thirteen digits: in FAN Courier's API 2.0 documentation, in an
open-source client, in lookups archived from its tracker and in the tracker's own replies.
They start with `1`, `2`, `3`, `4`, `5` or `7`, but FAN publishes no length, prefix or
check-digit rule. Thirteen digits are shared with several posts and couriers, so a
low-confidence rule offers FAN Courier for those starts alongside them, and recognition
asks it first for a lookup from Romania; elsewhere only a provider naming it gets it asked
(`servedCountryLookupsOnly`). No other carrier's sample or parcel starts with `70`, so
`fan-courier-2` puts FAN Courier first for the `7000` series and recognition asks it
wherever the parcel comes from. Archived lookups of numbers starting with `9` come back
unknown, so no rule offers FAN Courier for them.

The tracker also takes the 24-digit barcode of a parcel the EURODIS network hands FAN in
Romania, as EURODIS's own tracker names FAN Courier there, and answers it with the AWB FAN
gave the parcel and FAN's scans. No rule offers FAN Courier for 24 digits: the barcode
reaches it when the sending post names FAN as the delivering carrier. The adapter refuses
any other shape without a request.

## Notes

- The reply must name the requested AWB in `awbNumber`; for a EURODIS barcode, `content`
  must name the barcode beside a thirteen-digit `awbNumber`. An unknown AWB comes back without
  one, with the requested number in `content` and the tracker's "not found" message, in
  English or Romanian; only that reply is not found. Another message, an AWB without events,
  an empty reply, a rejected request or a missing page is inconclusive, and a Cloudflare page
  is a challenge. FAN's page shows the message sent with a 404 or 422, so the diagnostics keep
  the status and that message, without long digit runs.
- A 404 saying "The AWB has been registered by sender" is the sender's label before FAN has
  the parcel; the same AWB answers with its scans once FAN does. It is the shipment listed
  without scans, and recognition takes it as FAN's number. The message naming another AWB in
  `content` is inconclusive.
- Events are mapped by code in [status.ts](status.ts). The codes and their names come from
  the event list in FAN Courier's API documentation; S56 (handed in at a FANbox or collect
  point) and S65 (held for the next transport abroad) are named only by the tracking page's
  own code. S46, handed over on a delivery point, waits for collection: the documentation names
  FANbox lockers, PayPoints and offices delivery points. S8, the delivery at a FAN office, waits
  there too: the documentation offers it to a recipient who wants to pick the parcel up. S55, too
  big for the FANbox, leaves the parcel on its way at the depot's sorting, and ends the courier's
  round as a failed attempt. Codes whose meaning no source settles, such as S49, keep no stage.
- A refusal or a return is an exception, not a return to the sender: the return travels under
  an AWB of its own, which the page shows and the adapter does not follow.
- The page hides the events after the last delivery, and so does the adapter.
- Clocks carry no offset and stay local wall times, read in the catalog zone.
- The masked name of the person who signed a delivery is `signed_by`. Weight and sides are the
  label's, in whole kilograms and centimetres, which FAN's page does not show; a size with two
  sides of one centimetre is a form left at its least and is not read. The reply numbers the
  service, and [services.ts](services.ts) holds the names FAN's
  [API documentation](https://www.fancourier.ro/wp-content/uploads/2025/09/EN_FANCourier_API_130825-1.pdf)
  gives those numbers.
- The contents are what the sender typed, an order number or a list of goods, and the payment date
  is the sender's cash on delivery: neither is read. Nor are the AWBs of the return, the
  redirection, the reimbursement and the signed paper, which are other shipments.
- Recognition asks the tracker and knows an AWB when it returns events.

## Links

FAN Courier's tracker writes the AWB into its address as `?tracking={number}` and renders
that number back when the page loads, on `/awb-tracking/` and on the English `/en/awb-track/`.
Older links put the AWB in `awb` or in the path.

## Limitations

Partner barcodes are kept whole and are not substituted for an AWB in a native handoff:
a EURODIS barcode's result keeps the barcode, not the AWB the reply names.
Reference searches, which the page also accepts, are not supported. The reply has no
estimate, sender or pickup point.

## Testing

```sh
FAN_COURIER_TRACKING_NUMBER=... FAN_COURIER_UNKNOWN_NUMBER=... npm run test:carriers:live -- carriers/fan-courier
```
