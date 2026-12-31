# SF Express

SF Express waybills (12 digits, or `SF` + 13 digits), tracked through the anonymous route query
behind the official [Taiwan tracking page](https://htm.sf-express.com/tw/en/dynamic_function/waybill/),
driven by the TRAWL browser service.

The `SF` family identifies the carrier, following the official
[waybill layout](https://open.sf-express.com/InternalWaybillGuide).
Unprefixed waybills remain ambiguous with other carriers. Both forms end in a check
digit over the serial after the three-digit area code. An `SF` number that fails it stays a
suggestion. For twelve digits alone the check changes nothing: one number in ten passes it, and
other carriers' twelve digits are far more common, so SF Express stays in catalog order there.
Area 631 is the exception: SF tracks its waybills though they fail the check, so `SF631` and ten
digits names SF Express on its own.

## How it works

1. `trawl`: TRAWL opens the Taiwan page for the number (tiers 2–3, no plain HTTP) and captures the
   page's own call to
   `GET https://htm.sf-express.com/sf-service-core-web/service/bills/{number}/routes?lang=en&region=tw&translate=&app=bill`.
   - The page opens a GeeTest v4 slider in bind mode with no start button, which TRAWL's generic
     solver can't drive. The scoped helper [`sf-express-session.mjs`](../../trawl/sf-express-session.mjs)
     solves it; see [`trawl/README.md`](../../trawl/README.md). A puzzle its detector cannot read is
     replaced through the widget's refresh button, at most twice, rather than failing the lookup.
   - The page adds its own short-lived verification headers. Each lookup uses a fresh isolated
     context; no cookies, tokens or phone suffix are stored.
   - Only a capture whose URL matches that number and query exactly counts. A hidden widget is not
     success.

Budget: 45 s by default (max 60 s), including a 15 s TRAWL transport allowance.

## Notes

- There is no reliable not-found. `code: 60000` (`运单路由查询被管控`, query restricted) and captcha
  failures (`code: 1` "captcha verification failure", `70000`) are challenges; synthetic numbers get
  `60000` too. `500` is indeterminate, and so is an empty success envelope: SF sends one for
  waybills it has scanned too. The envelope carries the reason `portal_not_found` so a consumer
  can tell SF's answer from an outage; `500` has no reason.
- On the capture: 401/403 is a challenge, 404/410 means the endpoint is gone, 429 is rate limited
  (honours `Retry-After`).
- Exactly one `result` entry must have `id` equal to the number. Sibling references and
  shipment-wide personal detail objects are ignored.
- Each scan is classified by its own `opCode`. Code `202` (已出库) sits in the frontend's warehouse
  "delivered" group but means warehouse dispatch, not delivery. Codes `8000` and `70` depend on
  their `stayWhyCode`: the frontend groups `70` with reasons 5, 7 and 65 with the delivery round,
  and its other reasons are a failed attempt or a parcel left at a pickup point. With another
  reason, its remark that the parcel waits at a warehouse for inspection and acceptance, or for
  the warehouse's receiving fee to be confirmed or paid in advance, is the delivery round too:
  the receiving warehouse checks it, or its fee is settled, before it signs. A remark that says the delivery failed is
  a failed attempt whatever the reason, and so is any other reason: SF's [route code
  list](https://github.com/yeyong123/express_api/blob/HEAD/express/sf.go), a copy of its open platform's, words `70`
  as a delivery that did not succeed. The list also settles the codes the frontend leaves out. `8000` with another
  reason stays unclassified. Code `99` is read by its remark: "being returned" is the way back to the sender and
  "being forwarded" a parcel sent on, and its other remarks stay unclassified. So is `77`: a parcel "queuing up for
  flight resources", or slowed by public holidays, is on its way, and one whose export or import information is still
  "waiting to be provided or checked" is at customs. So is `517`: the return the customer asked for,
  accepted, is an exception, since scans can still follow before SF turns the parcel back. After either, a move or a
  round is the way back, an exception, and a delivery the parcel returned, whatever the summary says; the recipient's
  request to send it on to another address, accepted the same way, is a parcel on its way. Code `125` is a parcel
  waiting for collection: the courier put it in a Hive Box locker. A drone's take-off and landing (`1051`, `1061`)
  between two stations are in transit, not a flight that tells export clearance from import.
- "Signed by 3rd party" is a delivery (code `80`), also when its brackets name a courier station: SF writes it for
  whoever took the parcel, a company or a warehouse too, scans nothing afterwards, and has codes of its own for a
  parcel that waits for collection. The brackets name who signed.
- Summary `expressState` `99` is broad transit, so a mapped latest scan wins over it. Other summary
  states win over the scan.
- `scanDateTime` has no offset. Every scan's clock reads UTC+08:00, the time of mainland China,
  Hong Kong, Macau and Taiwan, none of which keeps daylight saving, wherever the scan was made.
  SF's international history, which 17TRACK relays with each scan's offset, places scans at sites
  in Australia, the United Kingdom, Belgium, France and the United States at the instants these
  clocks give on UTC+08:00, hours from the sites' own clocks, and flights between China and those
  countries only take a plausible time on that reading. A scan's instant comes from its own clock
  alone. The newest scan is the last update, and a delivered parcel's newest delivery scan the
  delivery time. Events sort by their clocks, like the portal.
- The estimate is `queryPromise`, the time the page says the parcel should arrive before, on the
  scans' clock. Past SF's promise for the shipment (`promiseTime`), or before it for a parcel under
  way, that time can be a slot of the day it is asked on in China (12:00, 18:00, 20:00 or 22:00, then
  the next noon), wherever the parcel is and however old its last scan: a placeholder, which is not
  read. When SF works the estimate out again
  (`delay`), the earlier one is withdrawn.
- Universal providers copy SF's scans to the second on that clock, in their own wording. The app
  lets SF's scan take over the copy stored at the same instant when each is the only one there.
- A scan's `zoneCode` names its site, a three-digit mainland area code (`755` is Shenzhen) with
  letters for the site, `852` or `853` for Hong Kong or Macau, or abroad an airport's code with a
  number and a letter. A scan's clock does not follow its site.
- A pickup, a delivery round and a delivery name no site. On SF's own network (`579WBD15A`) such a scan
  takes the place that the oldest other scan with its `zoneCode` names. A truck's position near a town
  (`310`) and a locker name no site, and abroad a partner's delivery keeps the code of its depot,
  however far from it, so those codes place nothing.
- "AWB Info & POD" rows are proof-access links, not scans, and are dropped. A remark keeps SF's
  wording, delivered scans included. A courier's remark names them and gives their number, and a
  service point's brackets can hold its street address after its name; both stay in the remark,
  and the scan's place is read without them. The courier of the newest round on the way to the recipient is the
  parcel's `courier_name`, with the number as `courier_phone`. A delivery worded "Delivered (，<name>)", its first
  part in brackets left empty, reads "Delivered", and the name is who signed for the parcel.
  The Hive Box locker or SF CVS store a remark names is the `pickup_point`, with its address where
  the remark gives one, while the parcel waits there and once it is collected there, not after it
  has moved on.
- The English remarks name some sites in Chinese with their English name in brackets,
  `【<Chinese>（<English>）】`; the remark keeps the English name. The stage still reads the whole
  remark. A few remarks come in Chinese whatever the language asked, one template each: the
  flight SF put the shipment on from an airport city near the planned one (`105`), a truck on a
  long-distance run near a city, with the distance to the next station (`310`), and a departure
  for a site named without brackets (`36`). They read in English with their places as SF writes
  them; the flight's closing assurance is left out, and any other wording stays as SF gives it.
  The app lets the scan take over the row stored with the Chinese name or wording when each is
  the only one at that instant.
- The truck's position on a long-distance run (`310`) comes on a timer, every four hours to the
  second, each near the city it then passes, so the scan carries `timed_position: true`: a
  check for made-up scans leaves its rhythm out.
- A scan's `location` is the first site its remark names in brackets ("arrived at 【…】",
  "loaded at 【…】, prepare to send to 【…】"), or the place a remark waits at without them ("in
  transit at US,TX,TOWN, please wait"), read town first as `TOWN, TX, US` so its country ends it as
  elsewhere and without a depot's code ("NL,TOWN,NL0001"), as a site behind its country's code is
  ("US TOWN Gateway01A" is `TOWN Gateway01A, US`), or the operation centre an unbracketed departure (302) or
  arrival (305) names. A flight's take-off, "on 【a flight from A to B, with a stopover at C】",
  is placed at A, or by its site's code when SF leaves A empty. One with neither A nor B reads "on a flight", and the "Address："
  SF leaves empty after a service point abroad goes from the remark. A Chinese name stays as SF
  writes it, apart from the airport cities and airports abroad its flight remarks name only in Chinese, such
  as 安克雷奇 for Anchorage, which read in English in the remark and the place. A remark about a courier or a signature,
  or one with a phone number there, may name a person, so it gives none, and neither does a delivered scan, a country code
  given twice ("AU,AU"), a node abroad SF names only by country, "CB" (cross-border), a role and a
  node code ("CN CB Subcontractor01AB"), or the time SF says it will next update the shipment
  ("at 【22日凌晨】").
- SF words customs clearance the same at origin and at destination (`605`, `15`, `16`, `18`). One before
  the first flight, with a flight after it, is the export clearance and reads in transit; without a
  later flight it stays customs, since a shipment by road may be cleared on import before any flight.
- Not used: [SF International](https://www.sf-international.com/us/en/support/querySupport/waybill)
  (SF's own captcha, icons to select in order, before any tracking call) and the Mainland China
  portal (GeeTest plus phone verification).
- Not used: SF's Android apps. `com.sf.hmto` posts to
  `https://hmto.sf-express.com/cx-app-query/query/app/waybillNo/queryWaybillByBNo` with a signature
  computed in a packed native library, and asks for the last four digits of a phone number. Its
  scans carry a date and a time with no zone. `com.sf.iapp` posts to
  `https://iccsp.sf-international.com/iccsp/api/app/queryRouteV1`, which requires a signed-in token.

## Links

The library reads SF's own waybills from links to its trackers: SF International's page,
`sf-international.com/{site}/{lang}/support/querySupport/waybill?No={number}`, which fills its
search from `No` and runs it, the Taiwan page, with the number in the fragment, and
`sf-express.com` waybill detail pages.

## Limitations

- Anonymous access may not cover every shipment class; restricted numbers get `60000`.
- SF hands international parcels to local partners in some countries, but no reply seen names the
  partner or its number, so there is no hand-off.
- The reply gives a weight without its unit, which the page does not show either, so it is not read.
  Neither are facility IDs and personal detail blocks. At most 100 of 500 scans are kept, and a
  longer history is marked truncated.

## Testing

`npm run test:carriers:live -- carriers/sf-express` with `FLARESOLVERR_URL` and
`SF_EXPRESS_TRACKING_NUMBER`. Optional: `SF_EXPRESS_EXPECTED_EVENTS` (exact event count) and
`SF_EXPRESS_CHECK_RESTRICTION=1` (checks that a synthetic number gets the restriction).
