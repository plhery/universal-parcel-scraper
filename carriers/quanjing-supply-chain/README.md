# Quanjing Supply Chain

Quanjing Supply Chain (权璟供应链) is a Zhejiang cross-border forwarder. Its site links its own tracking page,
logistics.zjquanjing.com/client/#/track.

## How it works

1. `direct`: `POST https://logistics.zjquanjing.com/api/client/order/GetOrderTrack` with `{"code": number}`, the
   request the tracking page makes, with no key, cookie or CAPTCHA.
2. `retry`: one more lookup when the first fails to reach the site or hangs. The first gets half of the budget.

## Notes

- Code 1002 with "单号不存在" (the number does not exist) is the answer for a number the firm holds nothing under.
  The lookup uses the same code for its other refusals, such as a number that is too short, so any other message
  is an unfinished lookup.
- Code 0 holds the waybill's rows, each a time and a wording. The page prints them as given. A waybill held without
  rows has no history yet.
- Rows are read newest first. Their times carry no zone and may come from the last-mile carrier, so they are kept as
  wall clocks.

## Limitations

- No Quanjing waybill has been seen found under a public number. The found reply is read as the tracking page reads
  it, and rows are staged by the shared wording rules. The live check covers the route and its not-found answer.
- No place, destination or delivery estimate.
- The page does not take a number from its address, so there is no tracking link.

## Numbers

No public page shows a Quanjing waybill number, so there is no rule and detection never offers the carrier. Parcels
reach it by an explicit carrier or a universal provider's carrier name. The adapter takes 8 to 40 letters, digits and
hyphens, as the lookup refuses fewer than 8 characters.

## Testing

Set `QUANJING_SUPPLY_CHAIN_TRACKING_NUMBER` (and `QUANJING_SUPPLY_CHAIN_UNKNOWN_NUMBER` for the not-found answer)
outside the repository and run `npm run test:carriers:live -- carriers/quanjing-supply-chain`.
