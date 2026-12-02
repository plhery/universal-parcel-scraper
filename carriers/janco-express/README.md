# JANCO Express

JANCO Express (Janco Express Limited, 駿高速運) is a Hong Kong courier in the Janco group. It runs its own courier
lanes from Hong Kong to Bangladesh, Cambodia, India, Myanmar, Pakistan, Sri Lanka and Vietnam, and from South and
East China to Bangladesh, and brings parcels into Hong Kong from Korea, India and Bangladesh. Its site is
jancoexpress.com. JANCO eCommerce, a sister company in the group, keeps its own orders on a separate tracker
and is not covered here.

## Numbers

Its order numbers are `JE`, two letters and eight digits in the one public example, from its own API manual,
which its tracker still finds. `janco-express-1` suggests that layout at low confidence, since one example is
all there is. The manual allows order numbers of up to twenty characters; the rule covers only the layout seen.
It leaves out a Z as the fourth character, which is StarTrack's consignment layout. The adapter takes 6 to 20
letters and digits with a digit.

## How it works

1. `direct`: one form POST, as the tracking page at `track.jancoexpress.com/cargotracking_xp/itxp/xpop/xpordertrack`
   sends it, with no key, cookie or CAPTCHA: `query_name` `iteleo_sql\d_sp_iteleo_single_cargo_track`, backslash
   included, and `query_json` with `as_tracking_type` `XPORDER` and the number in `as_tracking_no`, to
   `https://track.jancoexpress.com/cargotracking_xp/api/itcommon/general_sql`.
2. `retry`: one more try when a request fails to reach the tracker or hangs.

An empty list is not found. A row for another number is inconclusive. A row without milestones, as the public
example has, is a booking with no history.

## Notes

- Milestones come as an XML string inside the row, as `row` elements the page reads for a status, a time and a
  remark. The adapter reads the status and time, from attributes or child elements as the page's XML reader takes
  either; no public order has shown milestones, so that part is checked against synthetic replies only.
- The times carry no zone and the page shows them as the browser's clock reads them, so they keep their wall clock
  in `local_time`.
- Milestones are free text, staged by the shared wording rules.
- The row also names the booking date, the customer's reference, the load and destination ports, the weights and,
  for a leg a co-loader carries, the co-loader's number without its name. The adapter reads none of them.
- JANCO eCommerce runs a separate tenant of the same platform under track.jancoecommerce.com, which does not know
  JANCO Express orders. The B2B API its manual documents needs an account.

## Links

The tracking page opens numbers from its `as_order_no` parameter, which takes several separated by semicolons.

## Testing

Set `JANCO_EXPRESS_TRACKING_NUMBER` (and `JANCO_EXPRESS_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/janco-express`.
