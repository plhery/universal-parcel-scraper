# DIMEX

DIMEX parcels are tracked on its own tracker.

DIMEX (Даймэкс), founded in Rostov-on-Don in 1998, is a courier and freight network of its own offices
and franchised agents across Russia, with offices in Kazakhstan, Belarus, Armenia, Kyrgyzstan and
Estonia. Its site is dimex.ws.

## Numbers

Its waybills are eight digits, a shape several other networks print, so there is no rule.

## How it works

The tracking page asks `tracking.dimex.ws/Tracking/{waybill}` with the waybill again as `nomer`, without a
session or CAPTCHA, and the service answers JSON. The adapter asks the same and reads the route: each row's date,
time and wording. A lookup that fails to reach the tracker or hangs gets one more try.

- "Информации по накладной не найдено." ("no information on the waybill") is a waybill the tracker does not
  hold: not found.
- "Истории по накладной нет." ("the waybill has no history"), given with the waybill's towns, or a route without
  rows, has no history yet.
- A reply for another waybill, another error, or an empty reply is inconclusive. On an empty reply the page goes
  on to an express-delivery order search that answers HTML; the adapter does not read it. HTTP 429 is a rate
  limit, and another HTTP answer an unavailable tracker.

## Notes

- Rows carry no codes; DIMEX's wordings are staged from its statuses, and other wordings by the shared rules.
- Times are the office's local time, as the page says, and are kept as wall clocks. The first row, the intake,
  gives its day alone by design.
- The last row's note is the surname of whoever took the item, or why it was not delivered. The adapter reads it
  as the signer when that row is the delivery and leaves out any other note, which can name a person too.
- The town the waybill goes to is all the reply gives of the recipient's address. The town it comes from is left
  out.
- The public waybills in `numbers.json` no longer have a route, so the found reply is synthetic, in the layout
  the tracking page's script reads, with the wordings of an archived lookup.
- The tracker answers any waybill it holds, so the adapter binds the reply to the whole requested waybill.

## Links

Tracking links carry the waybill as `nomer` on the `otslezhivanie-nakladnyh` page at dimex.ws.

## Testing

Set `DIMEX_TRACKING_NUMBER` outside the repository for a waybill with a route and run
`npm run test:carriers:live -- carriers/dimex`. The not-found check asks an invented waybill, or
`DIMEX_UNKNOWN_NUMBER` when set.
