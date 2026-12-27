# J&T Express Middle East

J&T Express Middle East is J&T's operation in Saudi Arabia, the United Arab Emirates and Kuwait,
with its own network, site and tracker apart from the other J&T operations. Tracked through the
lookup its tracking page makes.

## How it works

1. `direct`: one `GET https://cms.jtexpress.com/overseas/captcha/captcha-switch.json`, then one
   `POST https://ofmg.jtjms-sa.com/official/logisticsTracking/v2/getDetailByWaybillNo` with the
   body `{"waybillNo":["{number}"],"langType":"EN","ticket":"captcha-close","randstr":"captcha-close"}`
   and the page's `langType`, `timezone` and `countryId` headers. It needs no cookie, token,
   key or browser. The JSON reply has one answer, which names the waybill in `keyword` and lists
   its scans in `details`, newest first.
2. `retry`: the same lookup once more after a request that does not reach the site or times out.

- The page's captcha script, `captchaV1.js`, reads the switch before each lookup. Only
  `{"enabled": false}` turns the captcha off, and a switch the script cannot read counts as
  off; then it hands the lookup `captcha-close` as ticket and random string. The adapter reads
  the switch the same way and keeps its reading for five minutes. While the switch is on it
  reports a challenge without a lookup. A reply with code 1350200260, the page's cue to show
  the captcha, is a challenge too.
- An unknown waybill is HTTP 200 with code 135020020, which the page reports as not found. A
  found waybill without scans, which the page says it cannot track, has no history, with the
  reason `listed`: J&T knows the waybill. A 404 or
  a redirect is a moved route, and a page in place of JSON is a challenge.
- Codes 999001010 and 999001030 refuse the request's parameters. They are schema failures, not
  unknown waybills.
- The answer's `keyword` must be the waybill asked, as must any waybill a scan names.

## Notes

- A scan's description is the label the page heads it with, such as `Order creation`, and its
  `statusCode` is the provider code. The page reads the code only to pick an icon, and one code
  groups several labels, so the label stages the scan: through the map in `statuses.json`, else
  the shared wording rules. The delivery is labelled `Signed`, under the code of the transit labels.
- An import's clearance at the gateway in the Emirates is headed `Signed` too. Its sentence, "The parcel
  has completed customs clearance", tells it from a delivery: it reads as `Customs Clearance`.
- A pickup after a scan that moved the parcel, as an import's clearance and transit at the
  gateway branch, is J&T collecting it for the last mile, so it reads as in transit.
- J&T heads every move `In transit` and says which one in the sentence under it, so the description is
  what that sentence tells: the arrival at a sorting center or a station with its name, the departure with
  the next site, the handover to the last-mile company, or the customs warehouse, which is the customs
  stage. The wordings are the texts of the scan templates, so readers of other languages read them in
  theirs. A sentence of another form keeps the label.
- An order J&T has not picked up has one row, `Waiting for pick up`, without a branch or a code and
  dated at the lookup itself. It reads as registered and its event has no time: kept, the clock
  would show a new scan at every lookup.
- J&T heads a parcel put on a station's shelf `Delivering`, as it does the courier's round. The scan's type,
  `Shelf Scan`, tells the two apart and is its label here: in transit.
- `Abnormal Parcel`, J&T's problem parcel, is an exception. After the courier's round
  (`Delivering`), and after the shelf that follows it, it is that round failing, a failed attempt.
  `Return`, after such rounds, is the parcel on its way back to the sender, and so is `Returned parcel
  registration`, the station's request for it: the scans from there on carry the return leg. A transit or round
  among them reads as the return under way, the signature as the parcel back with its sender.
- A round out for delivery adds its courier and their phone to the label in brackets, and they are
  `courier_name`, without the station J&T can write after the name, and `courier_phone`. A
  problem adds its reason and remark. The reply leaves the fields for the reason empty on most problem
  parcels and gives it in the sentence under the label ("abnormal reason is [No answer]-[]"), so it
  is read there too. A sentence that opens with "Scheduled to [" names the day and hours the delivery was put
  off to, which are the expected delivery until the next problem or a later day's scan. The tracker turns those
  hours into the zone the request names, as it does the scan times.
- A cancelled order says who cancelled it only in Chinese, in `remark4`, which the adapter puts in English in
  brackets. On other scans that field holds a reason's number or the means of transport and is not read.
- The sentence under each label (`customerTracking`) is the scan's original wording. The delivery's
  signer is `signed_by`, and a recipient a sentence names in brackets `receiver_name`.
- A scan's location is its branch's town, province and country, which J&T writes by codes of its own for Saudi
  Arabia (`KSA`) and the Emirates (`UAE`). The branch's contact and the pictures of a delivery or a problem, which
  need a signed link, are not read.
- The tracker gives each `scanTime` in the zone the request's `timezone` names, the page's
  visitor's, without an offset: the same scan reads an hour later for `GMT+0400` than for
  `GMT+0300`. The adapter asks for Saudi Arabia's `GMT+0300` and reads every scan as an
  instant at `+03:00`; a scan whose branch is in one of the Emirates is then shown at `+04:00`.
  None of the countries it delivers in has daylight saving.
- `GET /official/waybillOrder/getDetailByNo` on the same host has only the sender's and receiver's
  towns and the same status. The adapter makes no second request.

## Limitations

- No estimate but the slot a failed delivery is put off to. Few scans fill `weight`, whose unit neither the reply nor
  the page tells, so it is not read.
- A scan in the UAE has its instant at `+03:00`, not at the UAE's own `+04:00`.
- A label neither the map nor the wording rules know has no stage.
- While J&T's captcha switch is on, every lookup is a challenge.
- A history longer than 100 scans keeps the newest 100.

## Numbers

J&T Express Middle East runs one network, site and tracker for Saudi Arabia, the United Arab
Emirates and Kuwait. Its tracking form accepts a waybill only as `JTE` followed by twelve
digits, and its tracker answers such numbers for all three countries. `j-and-t-middle-east-1`
claims that shape.

## Links

The tracker opens one or more waybills at `www.jtexpress.me/<country>/trajectoryList` from
`waybillNo`, where the country is `KSA`, `UAE` or `KW`; `www.jtexpress.ae` serves the same site.

## Testing

`npm run test:carriers:live -- carriers/j-and-t-middle-east`, with
`J_AND_T_MIDDLE_EAST_TRACKING_NUMBER` and optionally `J_AND_T_MIDDLE_EAST_UNKNOWN_NUMBER` set
outside the repository.
