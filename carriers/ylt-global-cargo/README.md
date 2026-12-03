# YLT Global Cargo

YLT Global Cargo (广州亿俐缇国际货运代理) is a Guangzhou forwarder with its head office in Dubai. It runs air, sea
and door-to-door lines from China to the Gulf, the United States and other markets, and clears customs there. Its
site's "物流查询" (tracking) link opens its customers' web client, web.gosun2.com, where the track query follows its
orders.

## How it works

1. `direct`: `POST https://web.gosun2.com/tms-app/order/tracks` with `{"orderCodes": [number]}`, the request the
   track query makes, with no key, cookie or CAPTCHA.
2. `retry`: one more lookup when the first fails to reach the site or hangs. The first gets half of the budget.

## Notes

- The client runs on 运力引擎 (gosun2), a freight-line SaaS. Its tools menu links YLT's own site, and the SaaS names
  YLT as its client.
- Each number asked comes back as an entry. `result: false` with "订单不存在" (the order does not exist) is a number the
  system holds nothing under. Any other reason, a missing entry or a code other than 200 is an unfinished lookup.
- Tracks are read newest first. Their times carry no zone, so they are kept as wall clocks.
- A track whose wording holds "货物已派送并签收" (delivered and signed for) is the delivery, as the track query's bundle
  reads it. The shared wording rules read the other tracks.

## Limitations

- No YLT order has been seen found under a public number. The found reply is read as the track query reads it. The
  live check covers the route and its not-found answer.
- No place, destination or delivery estimate. The signed receipt behind a delivered track asks for the
  consignee's phone digits and is not read.
- The track query's address holds its numbers in a JSON fragment, so there is no tracking link.

## Numbers

No public page shows a YLT order number, so there is no rule and detection never offers the carrier. Parcels reach it
by an explicit carrier or a universal provider's carrier name. The adapter takes 4 to 40 letters, digits and hyphens.

## Testing

Set `YLT_GLOBAL_CARGO_TRACKING_NUMBER` (and `YLT_GLOBAL_CARGO_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/ylt-global-cargo`.
