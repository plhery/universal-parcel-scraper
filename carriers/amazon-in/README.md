# Amazon India

Parcels Amazon carries within India, its shops' own and those other shops send with
[Amazon Shipping](https://shipping.amazon.in/), alone or through an aggregator such as
[Shiprocket](../shiprocket/README.md). Amazon's Indian tracker shows them to anyone with the number.

## How it works

`direct`: `GET https://track.amazon.in/api/tracker/{number}`, through
[Amazon Shipping's reader](../amazon-shipping/README.md) with this site's host. The reply, its codes and
its errors are the ones of Amazon's other trackers, whose README says how they are read. Recognition
asks the same call.

## Notes

- India is a carrier of its own because its numbers are: Amazon's other numbers start with letters and
  mostly open only in the buyer's account, so Amazon Shipping is never offered for a number. An Indian
  number has twelve digits, and no account is needed.
- Each tracker holds its own region's parcels only, so no other Amazon host is asked.
- Clocks are UTC. A promise of 18:29 UTC is the last minute of the day in India, and the day is given
  on India's clock.

## Numbers

Twelve digits from 37, the last a GS1 check digit. Many carriers write twelve digits, so the rule is low
and lists Amazon India first; only its tracker's answer names it. For a parcel outside India the tracker
is asked once the other carriers have missed the number.

## Links

`track.amazon.in/tracking/<number>` opens the parcel, and the library reads the number from it.

## Limitations

- An Amazon order that only its buyer's account may open is not found, as on Amazon's other trackers.
- The shop, the recipient, who took the parcel and where it was left are read as [Amazon Shipping](../amazon-shipping/README.md)
  describes. The recipient's contact and the pictures that prove a delivery are not.

## Testing

Set `AMAZON_INDIA_TRACKING_NUMBER` (and `AMAZON_INDIA_UNKNOWN_NUMBER` for the not-found answer) outside
the repository and run `npm run test:carriers:live -- carriers/amazon-in`.
