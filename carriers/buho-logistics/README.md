# Búho Logistics

Búho Logistics is a Mexican fulfilment company for online shops and retailers. It keeps their
stock in its warehouses, ships orders the day they arrive through partner parcel carriers and
follows each shipment to delivery on its own tracker.

## How it works

1. `direct`: one `POST https://api.tracking.buhologistics.com/tracking/orderstatus` with the number as `tracking_id`
   in a JSON body, as the tracking page sends it, with no cookie, token or CAPTCHA.
2. `retry`: one more request when the first fails to reach the tracker or hangs. The first gets half of the budget.

## Notes

- A number the tracker does not hold is HTTP 401 with the message `Order not found`: only that is not found. Another
  refusal, a failed lookup or an order under another number is inconclusive.
- The page draws the order's status code on a five-step rail. The adapter stages the status by that code, recorded
  in `statuses.json`, and by the shared wording rules when the code is new. The status is a row at the order's last
  update, worded as the reply words it.
- The reply also lists the delivery incidents, such as failed attempts, with their dates. They are rows staged by
  their wording, and an incident the rules do not stage is an exception.
- The reply's times give no zone: each row keeps its wall clock in `local_time`.
- The reply names the delivery carrier. The result names it, with the number, when the catalog knows the carrier and
  the number fits one of its formats.
- Who took a delivered parcel is `signed_by`, unless the reply gives a branch's code in place of a name; the clause of
  the wording that names them is cut. The recipient's name and address are not read: their layout is not known.

## Limitations

- The reply holds the status and the incidents, not the carrier's scans, so the result is marked `summary_only` and a
  fuller history from an enabled provider can replace it.
- The reply's `event_log` has no known layout and is not read. No place, delivery estimate or weight.

## Numbers

The tracker follows the partner carrier's number, such as a Paquetexpress number. No number of Búho's own is known,
so there is no rule and detection never offers the carrier: parcels reach it by an explicit carrier or a universal
provider's carrier name. The adapter takes 4 to 40 letters, digits and hyphens.

## Links

The tracker reads a number from its `id` parameter and searches on load.

## Testing

Set `BUHO_LOGISTICS_TRACKING_NUMBER` outside the repository for a found order, such as the public sample in
`numbers.json`, and run `npm run test:carriers:live -- carriers/buho-logistics`. The not-found check asks an invented
number, or `BUHO_LOGISTICS_UNKNOWN_NUMBER` when set.
