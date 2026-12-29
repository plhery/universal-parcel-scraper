# Walmart

Walmart delivers many of its online orders in the United States with its own drivers, those of other sellers on
walmart.com among them. This adapter tracks those parcels. An order Walmart ships with FedEx, UPS or USPS has
that carrier's number.

## How it works

1. `direct`: one `GET https://www.walmart.com/api/tracking?trackingId={number}&language=en`, the request of the
   guest tracking page. It needs no key, cookie or browser.
2. `retry`: one more read when the first fails to reach Walmart or hangs, inside the budget.

- A number the tracker does not hold gets HTTP 520 with the same `Internal Server Error` body as a fault, so
  it is inconclusive, never not found.
- The site's robot check, as a page, a refusal or a redirect to `/blocked`, is a challenge.
- The reply must repeat the whole number asked.
- Recognition makes the same request.

## Notes

- A scan's description is the message the page shows. Its code gives the stage, mapped in
  [`statuses.json`](statuses.json); one code can come with several messages.
- `Package Shipped` is the shop's handover, right before the drivers collect the parcel at the fulfillment
  center.
- Scans are wall clocks of the place they happened at, without a zone. The scans of the delivery round, and the
  arrival at the facility it starts from, name no place: they are read on the clock of the destination's state.
  The other scans stay `local_time`.
- `deliveryDate` is the current estimate until the parcel is delivered, and `estDeliveryDate` the first one.
- A parcel sent back can be answered with the headline `Returned` and no scans. It is reported by that status
  alone. The headline `Canceled` sets the stage too, also beside scans.
- The recipient's state and ZIP code, the seller and a required signature are read. The reply also names the
  driver with a phone number and the coordinates of the doorstep, none of which the page shows, so they are
  left out.

## Limitations

- No weight, recipient's name or proof of delivery.
- In a state with two time zones the round is read on the clock most of the state keeps.

## Numbers

Walmart's own deliveries have twenty digits that begin with `555`. No check digit is known, and other carriers
print twenty digits, so the rule is low and recognition asks Walmart. The adapter takes no other number:
one of another carrier is that carrier's to track. The sample is in [`numbers.json`](numbers.json).

## Links

`https://www.walmart.com/tracking?tracking_id={number}` opens one parcel. Walmart links the numbers of other
carriers the same way, so a link names Walmart only for a number of its own form. The page has no search box.

## Testing

`npm run test:carriers:live -- carriers/walmart`, with `WALMART_TRACKING_NUMBER` set outside the repository.
