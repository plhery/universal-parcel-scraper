# J&T Express China

J&T Express China's domestic network. Tracked through the lookup its tracking page makes, with
the last four digits of the recipient's or sender's phone the tracker asks for.

## How it works

1. `direct`: one
   `GET https://official.jtexpress.com.cn/official/waybill/trackingCustomerByWaybillNo/v_7` with
   `waybillList`, the phone digits in `phoneLast` and the captcha's `randstr` and `ticket` left
   empty, as the page sends them. The page signs each request: its `times` header is the time in
   milliseconds and `sign` is MD5 of MD5 of a constant the page ships and that time. It needs no
   cookie or browser. The JSON reply has one answer per waybill, which names it in `keyword` and
   lists its scans in `details`, newest first. An answer without scans carries a `code`, with
   which the page asks `v_5` for them; the adapter does the same.
2. `retry`: the same lookup once more after a request that does not reach the site or times out.

Recognition asks the site's six-month check, which takes no phone digits: a signed
`POST https://official.jtexpress.com.cn/official/waybill//trackingCustomer/halfYear/flag` with
`{"waybillId": …}`, a route the page's script defines beside the lookup. It answers `true` for a
waybill J&T China issued in the last six months, which is known without an activity date, and
`false` for any other, an older one included, which is unknown. Another answer is a schema
failure, and a network failure gets one retry.

- The digits come from the optional `phoneDigits` input, which the catalog offers for this
  carrier. Without four digits the adapter asks the six-month check alone: a waybill J&T issued
  asks for them (`input_required`, `parcel_found`), and universal providers answer meanwhile.
- Code 1350200255 (`手机号不正确`) answers wrong digits and unknown waybills alike, so the adapter
  then asks the six-month check. For a waybill J&T issued it is `input_required` with the reason
  `phone_digits_mismatch`, and universal providers answer instead.
- A waybill the check does not know is inconclusive (`portal_not_found`), not a not-found: one older
  than six months reads the same. A check that fails leaves the digits asked for.
- An answer that leaves the waybill out is not found. A known waybill without scans in either
  stage has no history. Code 149000017 refuses the request's signature or parameters and is a
  schema failure. A 404 or a redirect is a moved route, and a page in place of JSON is a
  challenge.
- The answer's `keyword` must be the waybill asked.
- The digits and the second stage's `code` are credentials. They stay out of error messages and
  request diagnostics, and the digits never reach a universal provider.

## Notes

- A scan's description is its sentence (`customerTracking`), with the courier, the signer, the
  pickup station and the phones it names, without the line that sends to customer service
  (`物流问题…`) and the courtesy ([wording.ts](wording.ts)). A scan without a sentence shows its
  status. The first hub or site a sentence in one of the tracker's known forms names in 【】 is
  the scan's location.
- The status the page heads a scan with, such as `运送中`, is its code and stages it through
  `statuses.json`. A scan without one is staged by the words of its sentence's form, or else by
  the sentence without the people, phones and bracketed text it names.
- A parcel brought to a transit warehouse that puts a new waybill on it and sends it on
  (`将由中转仓换单发往目的地`) is in transit under any status: J&T's part is over, the parcel's trip
  is not. A warehouse that signs for a parcel without that sentence is its address, and the
  parcel is delivered there.
- A delivery's `签收人：…` gives `signed_by`, `收件人是…` gives `receiver_name`, and the answer's
  `receiverCityName` gives `receiver_address`. The station that keeps the parcel, with its
  `取件地址` or the address its reminder gives (`记得早点来【…】取它回家吧`), is `pickup_point`.
  The signer and the station end once the parcel moves on or goes out again.
- The courier the newest round, delivery or pickup names in 【】 after `快递员` is `courier_name`, and a
  phone written beside the name is `courier_phone`. A station named in the courier's place is left
  to the sentence.
- The delivery pictures are not read.
- Scan times are Beijing time, without an offset, and read as instants at `+08:00`.

## Limitations

- No ETA or weight.
- A lookup needs the phone digits; without them the history comes from universal providers.
- A history longer than 100 scans keeps the newest 100.

## Numbers

The tracker accepts thirteen digits, or `JT` or `UT` followed by thirteen digits, and puts `JT`
before thirteen bare digits. Archived lookups on J&T China's tracker carry `JT` numbers. J&T's
Philippine network prints the same `JT` and thirteen digits, so `j-and-t-cn-1` only suggests
J&T China alongside J&T Express. The rule is preferred, so J&T China comes first: parcels tracked
under these numbers abroad are nearly always J&T China's. It keeps J&T China to China
(`servedCountriesOnly`): for a lookup from
another country, recognition asks J&T China only once the other candidates have missed the number.
Bare thirteen-digit numbers are shared by many carriers and have no rule.

## Links

The link opens `www.jtexpress.com.cn/distM/serviceSearch.html?waybill={number}`, the tracker of
the phone site, on phones and computers alike: it fills the number in and asks for the four phone
digits. The home page form sends up to ten numbers to `jtexpress.com.cn/service.html` in
`indexIpt`, an address that sends a phone to the phone site's home page without the number. Both
name the parcel.

## Testing

`npm run test:carriers:live -- carriers/j-and-t-cn`, with `J_AND_T_CN_TRACKING_NUMBER` and
`J_AND_T_CN_PHONE_DIGITS` set outside the repository.
