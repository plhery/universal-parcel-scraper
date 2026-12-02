# Yicheng International

Yicheng International (易丞国际, 义乌市易丞国际货运代理有限公司) is a Yiwu forwarder. Its site is ywycgj.cn, whose
tracking page, `www.ywycgj.cn:8080/track.html`, is the guest tracker of Niumai's (牛迈网络) 国际快递助手 order system.
[niumai.ts](niumai.ts) reads that system for any firm that runs it.

## How it works

1. `direct`: one `GET http://47.110.254.43:3000/api/traces/{number}`, the request the tracking page makes. The API
   base is the one the page's `app/common/config.js` names. The page adds a bearer token from the browser's storage,
   which the API does not check; the adapter sends none.
2. `retry`: one more request when the first fails to reach the tracker or hangs. The first gets half of the budget.

## Notes

- Code 101 (对象不存在) is the answer for a number the firm does not hold. Any other code but 0 is an unfinished lookup.
- The lookup takes a waybill, internal, transfer or reference number. The waybill it returns must carry the number
  asked in one of its fields; a reply without it is refused.
- Rows are read as the page reads them: newest first, each with its text and place. A time with an offset is kept as
  that instant, which is how the page shows it; one without keeps its wall clock. The waybill's delivered, customs,
  returned and exception statuses stage the parcel when no row's wording does. A waybill with no row yet is listed
  without a history.
- The site, the tracking page and the API answer over plain HTTP only.

## Limitations

- No Yicheng International parcel has been seen found under a public number: the found reply is read as the tracking
  page reads it, and rows are staged by the shared wording rules. The live check covers the route and its not-found
  answer.
- The destination is a country id the page resolves with another request, and is not read. No delivery estimate.

## Numbers

No public page shows a Yicheng International number, so there is no rule and detection never offers the carrier:
parcels reach it by an explicit carrier or a universal provider's carrier name. The adapter takes 5 to 40 letters,
digits and hyphens.

## Testing

Set `YWYCGJ_TRACKING_NUMBER` (and `YWYCGJ_UNKNOWN_NUMBER` for the not-found answer) outside the repository and run
`npm run test:carriers:live -- carriers/ywycgj`.
