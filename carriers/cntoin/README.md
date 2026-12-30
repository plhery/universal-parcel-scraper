# CNTOIN

CNTOIN (CNTOIN 印度专线) is a Chinese forwarder with a line to India. The adapter reads its own
tracker at www.cntoin.com.

## How it works

1. `direct`: one GET to the home page, which opens the session (`PHPSESSID` and `tokenc` cookies)
   and holds the lookup's address in its script, signed for that session
   (`query.php?meter=track_query&nonce=…&timestamp=…&sign=…`). Then one POST of
   `query_number=<waybill>` to that address with both cookies and the page as referrer. The tracker
   runs FIRST LINE's software, and the adapters share the request
   ([trackQuery.ts](../first-line/trackQuery.ts)).
2. `retry`: the same pair once more, in a new session, after a request fails to reach the tracker
   or hangs.

The tracker answers plain HTTP only. No account, key, CAPTCHA or browser is needed.

## Notes

- The reply is JSON whose `data` is a piece of the page: the waybill (运单号), the number it is
  passed on under (转单号), its destination, the times it was ordered, received and signed for, and
  its rows, each a time, an area and the wording.
- 没有查询到轨迹信息 beside the number asked is no history. The page's own example gets that answer
  too, so it does not say that the waybill never existed. A lookup without the session's cookies
  answers 身份验证失败, which says nothing about the number.
- The rows carry no zone. Those at an airport warehouse (机场仓库 and a number), CNTOIN's own in
  China, are dated on Beijing's clock, and the warehouse is not given as a place. Other rows keep
  their wall clock, and a lookup dates them by their place
  ([clocks](../../places/README.md#clocks)).
- A time in the sign-off column makes the parcel delivered, whatever its last row says.
- The transfer number is given as the delivery company's number. The tracker does not name that
  company.

## Limitations

The recorded vocabulary holds the intake at the warehouse. Other rows get their stage from the
shared wording rules.

## Numbers

A waybill is `B` and nine digits, as the page's own example, or ten. Australia Post's
consignments can have the first form, GLS Italy's and DTDC's parcels the second, so the rule is
low-confidence. The line runs to India
alone, so recognition asks CNTOIN only for a lookup from India or China, or when a provider names
it (`servedCountryLookupsOnly`).

## Links

The home page holds the lookup's box and takes no number in its address, so there is no tracking
link. The search link goes over plain HTTP, as the site serves no HTTPS.

## Testing

`npm run test:carriers:live -- carriers/cntoin`, with `CNTOIN_TRACKING_NUMBER` set outside the
repository.
