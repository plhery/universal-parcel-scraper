# LTL KR

LTL (엘티엘) is a Korean forwarding and buying-agent service that gathers orders at its warehouse in
Weihai, China, and ships them to Korea, where a Korean courier delivers them. Its site is ltl.kr.

## Numbers

Its numbers start with L and run to eight to sixteen characters; the public sample is L and twelve
digits. The shape is too broad for a rule, so the adapter runs only for parcels filed under LTL.

## Retrieval

The order page asks `ltl-api/interfaces/api/searchInvoiceInfo` for the waybill with an access id and
key its script gives every visitor, without a login or CAPTCHA. The adapter sends the same GET. A
reply whose `status` is not "100" is an error the page shows, so it stays inconclusive. An empty
list is LTL's answer for a waybill it does not hold.

Each row has Korean wording, a status code and a wall clock. The codes seen on the public sample's
Korean courier scans are mapped; other codes are staged by their English words, so `delivered` and
`out_for_delivery` read as such. The courier's pickup from LTL is a hand-over, so it stays in
transit. A row's `detail` and `fileUrl` are dropped, since they may describe or picture the delivery.

## Limitations

The page draws the same empty list for a waybill not registered yet and for one LTL does not hold,
so a new waybill reads as not found until its first scan. The rows of the China leg and of customs
have not been seen.

## Links

The tracker has no per-shipment address, so there are no tracking links.

## Testing

```sh
LTL_KR_TRACKING_NUMBER=<waybill> npx vitest run --config vitest.carriers-live.config.ts carriers/ltl-kr/adapter.live.test.ts
```
