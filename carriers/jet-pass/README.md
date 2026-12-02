# Jet Pass Logistics

Jet Pass Logistics (广东佳时迅物流有限公司) is a Guangzhou forwarder that ships to Africa by sea and air and runs a
parcel consolidation (集运) service. Its site is jet-pass-logistics.com.

## How it works

1. `direct`: one `GET https://www.jet-pass-logistics.com/cservices/ordertrack?num={number}`, as the site's parcel
   tracking page asks it on load, with no cookie or token.
2. `retry`: one more request when the first fails to reach the tracker or hangs. The first gets half of the budget.

## Notes

- The site is a 朗信互联 consolidation site. A number the firm does not hold comes back as a single row,
  "抱歉暂无查询记录", stamped with the time of the visit: only that, or an empty list, is not found. The reply does not
  name the number, so the request alone binds it.
- The lookup answers an empty number with another parcel's rows, so the adapter never sends one.
- Rows are read as the page reads them: each keeps its time as a wall clock in `local_time` and its Chinese text,
  which often names the place, or its English text when there is no Chinese.

## Limitations

- No Jet Pass parcel has been seen found under a public number: the found reply is read as the tracking page reads
  it, and rows are staged by the shared wording rules. The live check covers the route and its not-found answer.
- No separate place, delivery estimate or weight.

## Numbers

No public page shows a Jet Pass number, so there is no rule and detection never offers the carrier: parcels reach it
by an explicit carrier or a universal provider's carrier name. The adapter takes 5 to 40 letters, digits and hyphens.

## Links

The catalog links to the tracking page with the number, which it looks up on load.

## Testing

Set `JET_PASS_TRACKING_NUMBER` (and `JET_PASS_UNKNOWN_NUMBER` for the not-found answer) outside the repository and run
`npm run test:carriers:live -- carriers/jet-pass`.
