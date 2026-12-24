# Worldnet International

Worldnet International (Worldnet International Couriers Inc.) is a New York premium courier with offices in Los
Angeles, London, Paris, Milan and Rome: on-board couriers and time-critical shipments for fashion, entertainment and
technology clients. Its site's "Track a Shipment" link opens tracking.lightening.co, its own tracking page.

## How it works

1. `direct`: `POST https://api.lightening.co/tracking` with `{"shipment_numbers": [number]}`, then
   `GET https://api.lightening.co/tracking/{shipment}` for the shipment's steps: the two requests the tracking page
   makes, with no key, cookie or session.
2. `retry`: one more lookup when the first fails to reach the tracker or hangs. The first gets half of the budget.

## Notes

- `{"error":"No entries found.","result":false}` is the answer for a number the firm holds nothing under. Any other
  error is an unfinished lookup.
- Only the row whose `pp_id` is the number asked is read. Its `status` is the current status, and its destination
  city and country are kept. `recipient` is who signed: the page shows it as "Signed By". Until someone signs, the
  page shows `actual_delivery_date` and `actual_delivery_time` as the estimated delivery. They are the
  estimate while the shipment is on its way.
- Steps are read newest first. The page says its times are the destination's local time; they carry no zone and are
  kept as wall clocks. A step without a date or time has not happened yet and is left out.
- The row's weight, which has no unit and which the page does not show, and its pieces are not kept.

## Limitations

- No Worldnet shipment has been seen found under a public number: the found reply is read as the tracking page reads
  it, and steps are staged by the shared wording rules. The live check covers the route and its not-found answer.
- No place on a step.

## Numbers

No public page shows a Worldnet shipment number, so there is no rule and detection never offers the carrier: parcels
reach it by an explicit carrier or a universal provider's carrier name. The adapter takes 4 to 30 letters and digits.

## Testing

Set `WORLDNET_TRACKING_NUMBER` (and `WORLDNET_UNKNOWN_NUMBER` for the not-found answer) outside the repository and run
`npm run test:carriers:live -- carriers/worldnet`.
