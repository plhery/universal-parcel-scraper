# J&T Express

Tracks J&T Express Indonesia waybills through the tracking router of its consumer app.
J&T's networks in the Philippines, Thailand and Vietnam have no direct lookup here.
[J&T Express Malaysia](../j-and-t-my/README.md) and [J&T Express Singapore](../j-and-t-sg/README.md)
have their own entries, and [J&T Cargo](../j-and-t-cargo/README.md) is a separate Indonesian network with its own site
and carrier id.

## How it works

1. `direct`: one `POST https://customerapp.jntexpress.id/jandt-app-ifd-web/router.do`
   per waybill, as the
   [Android app](https://play.google.com/store/apps/details?id=com.msd.JTClient)
   `com.msd.JTClient` sends it. The form body is `method=order.massOrderTrack`, `v=1.0`,
   `format=json`, an empty `sessionid`, and `data={"parameter":"{\"billCodes\":\"…\",\"lang\":\"en\"}"}`.
   The `time` header carries the epoch milliseconds and `sign` the MD5 of
   `interface:order.massOrderTrack,time:{time},billCodes:{waybill},secretKey:{secret}`.
   `platform`, `version` and `lang` repeat the app's values; the host's User-Agent is sent.

No account, session, device id, phone digits or CAPTCHA are involved. The signing secret is
compiled into the app, the same in every install, and is included with the maintainer's
approval.

## Notes

- The reply's `data` is a JSON document inside a string. It must hold exactly one bill
  whose `billCode`, and every scan's `billCode`, is the requested waybill.
- The router answers an empty `bills` list for any string it does not hold. That is not
  found only for the prefixes J&T Indonesia issues: `JD`, `JO`, `JX` and `JY` waybills read
  back from the router, and the help centre names `JP`. Other `J` prefixes, `JT` with
  thirteen digits (J&T Philippines' and J&T China's) and twelve digits (shared with other
  networks and with J&T Cargo) are inconclusive. That answer carries the reason `portal_not_found`, so a
  consumer can tell the router's answer from an outage.
- Router code `617` (signature refused), an HTML page, and HTTP 401 or 403 are challenges.
  Code `490` (the app version is turned away) and HTTP 404 or 410 are transport failures.
  Any other code, such as `500`, is inconclusive.
- Scan codes map through `status.ts`, which declares its `statusMap`; unknown codes are left
  to the shared classifier. J&T's developer pages list the codes its networks share
  ([Brazil's](https://open.jtjms-br.com/#/apiDoc/logistics/query)): 172 is the return scan.
- A scan shows the customer sentence as the router writes it, courier included: an
  out-for-delivery sentence ("Package will be delivered to your address by …") names the courier,
  whose phone follows in brackets, and both are `courier_name` and `courier_phone`, the name
  without the staff code some rounds write after it. A hold gives its reason, with the scan's
  note (`remark2`) in brackets where it has words. The name a delivered sentence gives is the
  signatory. The scan's English label takes the place of a missing sentence and of a returned
  parcel's, which names the sender.
- A hold that opens the history is registered: J&T has yet to pick the parcel up. After any other
  scan a hold is an exception.
- A scan's location is its town and province, with the scanning facility's coordinates as its
  point. A departure's town fields name the next stop and a confirmed return's (code 176) the town
  the parcel goes back to, while their coordinates stay the facility's, so these keep only their
  sentence. Scans from the router's own system network
  (`SISTEM` codes, `_AUTO` names) carry its registered town, not the parcel's, so they keep
  no place, nor a sentence that names one.
- The sender's name, the facility's phone and the pictures are not read. The other remarks repeat
  the sentence or are codes. Arrivals give a `weight`, another at each facility and down to zero, so
  it says nothing sure of the parcel's.
- Times: `scanTime` is a wall clock without a zone, and Indonesia has three. The scans read
  live were all made at facilities on Western Indonesian Time, which does not show whether
  facilities elsewhere keep their own clock. The clock stays in `local_time`; no offset or
  `timezone` is set. Scans keep the router's newest-first order.
- The reply names no country. The network delivers in Indonesia alone, which is the destination except on a
  return ([homeDestination.ts](../../places/homeDestination.ts)).

## Limitations

- J&T drops older histories: an old Indonesian waybill answers like an unknown one.
- A history longer than 100 scans keeps the newest 100.
- Recognition is asked only about the prefixes J&T Indonesia issues (`recognition.pattern`),
  since an empty answer settles nothing else. For another `J` prefix or a twelve-digit number
  J&T stays a suggestion and takes no place among the carriers recognition asks; the adapter
  answers such a number as unknown without a request.
- The Indonesian website's tracker, `query/findTrack` on `jet.co.id/index/router/index.html`,
  asks for the recipient's phone digits, so only the app's router is read.
- The Philippine router answers code `500`; Thailand and Vietnam need an account, and the
  websites ask for CAPTCHA or phone digits.
- Thailand's website, `jtexpress.co.th/service/track`, reads a waybill with
  `POST /api/v2/track/orderTrack` on `websiteapi.jtexpress.co.th/jts-tha-website-api`. Each
  request's `sign` header is the MD5 of its body and a constant in the page's script. That read
  wants a Tencent CAPTCHA ticket (code `20005` without one) and the last four digits of the sender's
  or recipient's phone, and `trackQueryVerify` wants the digits before it says whether J&T holds the
  waybill, so the adapter answers a `JTTH` waybill as inconclusive (`phone_required`) without a request.
- The link opens the Philippine tracking page. That page does not know a `JTTH` waybill, whose link
  opens J&T Thailand's: it fills the waybill in and asks for the phone digits itself.

J&T Indonesia's help centre says its waybills usually start with two letters, such as `JO`
or `JP`; the prefixes with enough public reports select J&T, and the others only suggest it.
`JTTH` with twelve digits is J&T Thailand's, a prefix
[ETrackings lists](https://etrackings.com/en/tracks/jt-express), and names J&T too.

## Testing

`npm run test:carriers:live -- carriers/j-and-t` sends a well-formed unknown Indonesian
waybill. Set `J_AND_T_TRACKING_NUMBER` to a real one to read its history.
