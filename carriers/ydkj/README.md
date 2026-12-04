# YDKJ

Tracks boxes of YDKJ (易达（深圳）跨境供应链管理有限公司, 易达跨境), a Shenzhen forwarder of China–Europe lines by
air, sea and rail with its own warehouses in the Netherlands, Belgium and Germany. Its site, www.fba11.com, is
served over plain HTTP only, and the tracking box on its home page posts to the site's own `/api/site` lookup.

## How it works

1. `direct`: one POST to `/api/site` with the number as `order`, which answers JSON. A box it holds comes back
   with `code` 1 and `msg.data` holding the box's `status`, `parcel_number`, `tracking_number` and `traces`
   (`info` at `time`). An unknown number gets `code` 0 and 找不到箱子：<number> ("box not found").
2. `retry`: the same request once more after it fails to reach the site or hangs.

The lookup needs no session, cookie or account, but answers HTTP 500 to the wildcard `Accept-Language` Node's
fetch sends by default, so the adapter sends a browser's. Recognition asks the same lookup.

## Notes

- The lookup matches parts of numbers: it answers a short or partial number with some other customer's box. The
  adapter reads a box only when its `parcel_number` or `tracking_number` is the whole number asked, and treats
  any other box as an indeterminate answer. The not-found answer must name the whole number asked.
- No box has been kept as a sample, since the only ones seen answered partial numbers. A found reply is read in
  the layout the home page's script reads. The box's `status` stages the parcel when the shared wording rules read
  it; otherwise the newest row they read does. The status map holds no wording of its own.
- Rows keep their wall clock: the lookup writes no zone.
- `code` 0 with any other message, such as the empty-number prompt, is a failed lookup, never not found.

## Limitations

- No places, delivery estimate, weight, service name, countries or delivery carrier. `tracking_number` is only
  used to match the number asked: its meaning is not known.

## Numbers

No public page shows a YDKJ number, so there is no rule and the corpus holds no sample. Detection never offers the
carrier: parcels reach it by an explicit carrier or a universal provider's carrier name.

## Links

The site has no tracking page that reads a number from its address, so the portal link opens the home page with the
tracking box. Its site is plain HTTP, so the weekly canary lists the carrier instead of probing it.

## Testing

Set `YDKJ_TRACKING_NUMBER` (and `YDKJ_UNKNOWN_NUMBER` for the not-found answer) outside the repository and run
`npm run test:carriers:live -- carriers/ydkj`.
