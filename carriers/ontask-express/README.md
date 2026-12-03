# Ontask Express

Ontask Express orders are tracked on its own tracker.

Ontask Express (安时达), run by 广州安时达国际供应链有限公司 in Guangzhou, ships goods from China to
Saudi Arabia door to door by air and sea, cleared through customs with duties paid at both ends,
and to the United Arab Emirates, Qatar, Kuwait, Oman and Yemen. It carries e-commerce small
parcels, delivers to Amazon and noon warehouses in the Middle East, runs warehouses in Jeddah and
Riyadh and has a line to Mexico. Its site is ontaskd2d.com.

## Numbers

Its tracker takes tracking numbers separated by spaces. No public page shows one or states their
layout, so there is no rule. The adapter takes 4 to 40 letters, digits, hyphens and underscores,
in upper case.

## How it works

1. `direct`: posts `{ "orderCodes": [number] }` to `/api1/logistic_sys/comm_order_tracking` on
   logistics.ontaskksad2d.com, as the tracker's script does, without a key, session or CAPTCHA.
2. `retry`: a lookup that fails to reach the tracker, or hangs, is sent once more.

The service answers each number with an order and `isExist`. An order it does not hold, which the
page shows as "Order not found", is not found. One it holds without scans, "No Info" on the page,
is listed without history. Any other code, an empty list or an order for another number is
inconclusive. HTTP 429 is a rate limit, a block page a challenge and another HTTP answer an
unavailable tracker.

## Notes

- The service echoes an upper-case letter O of the number as a zero, so the adapter compares the
  numbers that way.
- Scans come newest first, each an English and a Chinese wording and a time. The English wording
  is read, the Chinese one when there is no English. No wording is known yet, so scans take their
  stage from the shared wording rules.
- The page reads times with `new Date()`, so a time with an offset is an instant and one without
  is a wall clock.
- An order lists its dispatches, which the page shows inside it, a voyage number, and proof images
  on its scans. None of them is read.
- No public number is known, so the found reply is synthetic, in the layout the page's script
  reads.

## Links

The tracker reads numbers from its search field, not from its address, so no address opens one
parcel.

## Testing

Set `ONTASK_EXPRESS_TRACKING_NUMBER` outside the repository for a found order and run
`npm run test:carriers:live -- carriers/ontask-express`. The not-found check asks an invented
number, or `ONTASK_EXPRESS_UNKNOWN_NUMBER` when set.
