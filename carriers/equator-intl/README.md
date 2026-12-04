# Equator International

Equator International (浙江赤道供应链有限公司) is a Yiwu forwarder of sea, air and rail freight to Amazon FBA and
overseas warehouses, mainly in North America; 17TRACK lists it as Equator Intl. The tracking form on its site,
equatorintl.com.cn, opens its own system at ywcd56.com, whose guest tracker is track.ywcd56.com.

## How it works

1. `direct`: one `GET https://api.ywcd56.com/newTrackLocusinfo?waybill_num=<number>`, the request the guest
   tracker sends. No cookie, token, CAPTCHA or account is needed. The reply is JSON: `code`, the rows in `data`
   (a row code, a Chinese and an English text, a date and a clock), and the order's fields in `ddInfo` and `tdInfo`.
2. `retry`: one more request when the first fails to reach the site or hangs. The first gets half of the budget,
   so the retry fits in the rest.

- The lookup matches more than the waybill number: another reference can bring up an order under another waybill.
  The reply must name the number asked, in the order's fields or in the booking row (`订单号：<number>`); a reply
  naming another waybill, or none, is indeterminate.
- Code 201 with `当前订单不存在` is the system's answer for a number it holds no order under, which is not found.
  Other 201 messages, such as a number of the wrong length, are refusals.
- Rows without a date are the steps not yet reached and are left out, as are estimates (`预计…`). A midnight clock
  is the page's mark for a day without a time, so that row keeps its date only.
- Rows keep their wall clocks, with no instant, as the system gives no zone and its rows name no place.
- The row codes the page's script names give stages; other rows are staged by the shared wording rules, on the
  Chinese text and then the English one.

## Limitations

- No Equator waybill has been seen found: the found reply is read in the layout the page's script reads and the
  lookup gives, and most of the firm's row codes and texts have not been seen.
- The ship, ports, delivery estimate, destination warehouse and proof of delivery the page shows are not read.

## Numbers

No public page shows one of its numbers, so there is no rule and the corpus holds no sample. Detection never
offers the carrier: parcels reach it by an explicit carrier or a universal provider's carrier name. The adapter
answers any number of 5 to 40 letters and digits with a digit.

## Links

The guest tracker reads the number from its `num` parameter in the address fragment and looks it up on load.
The firm's site links `ywcd56.com/#/Waybill?num=` the same way.

## Testing

Set `EQUATOR_INTL_TRACKING_NUMBER` (and `EQUATOR_INTL_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/equator-intl`.
