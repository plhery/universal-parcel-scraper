# Magnum Transportation

Magnum Transportation (Magnum LTL) is a less-than-truckload and truckload freight carrier based in
Fargo, North Dakota. Its site is magnumlog.com. Tracked through the quick track of its customer
site.

## How it works

1. `direct`: one request, as the quick track's script makes it. It needs no account, cookie or
   browser. `POST https://cs.magnumlog.com/api-quick-track.php` with the form fields `refnumber`,
   the number, and `type=BILL_NUMBER`, the Track Shipment form's default. The JSON reply is
   TruckMate's `OrderRetrievalResponse`: per bill, a header and its status history.
2. `retry`: the request once more after a network failure or timeout. The first try gets half of
   the budget.

- An unknown number gets one header with every field empty and one empty status row, which the
  page words "Freight bill not found". That is not found.
- A bill with no status left once the hidden and back-office rows are dropped is listed without
  history.
- The header's `Bill_Number`, padded with spaces, must be the whole number asked. Another bill,
  several bills or an error the page does not read as a missing bill is inconclusive.
- A 429 is a rate limit. A redirect, another HTTP error or a web page in place of the JSON is an
  unavailable service.
- No detection rule offers Magnum numbers, so recognition only confirms a number a caller names.

## Notes

- Each status has its TruckMate code, which stages it, and its description, which is its wording.
  A dispatch, an assignment or a load offer can be the pickup's or the delivery's, and delivery
  appointments say nothing of where the freight is, so those codes have no stage.
- The reply lists the history in no order. The adapter sorts it newest first and drops repeated
  rows, as the page does.
- The page hides the codes of notes, rating, billing queues and credits. The adapter also drops
  the audit, billing approval and billing rows, which the back office writes days after the
  delivery and would otherwise be the latest status.
- Each status time carries Magnum's offset and is kept as it is stated.
- The estimate is the scheduled delivery, `Deliver_by` to `Deliver_by_end`, as days, dropped
  after the delivery or a cancellation. The delivery time is the header's `Actual_Delivery`.
- The weight is converted from pounds. The destination's postcode, all the reply gives of it, is the
  recipient's address. The origin's, the zones, pickup window and pallet count are not kept.
- The form's other trace types, a Magnum or connecting line pro bill, a bill of lading or a
  booking number, are not looked up: they can bring back other bills.
- The found fixture is synthetic, built on the layout of live replies.

## Numbers

Magnum Transportation publishes no PRO number format, and no public page shows one of its numbers,
so there is no rule. The adapter accepts 5 to 20 letters and digits with at least one digit.

## Links

No tracking link is known.

## Testing

`npm run test:carriers:live -- carriers/magnum-transportation`, with
`MAGNUM_TRANSPORTATION_TRACKING_NUMBER` and optionally `MAGNUM_TRANSPORTATION_UNKNOWN_NUMBER` set
outside the repository.
