# Australia Post

Australia Post articles and consignments (10–34 alphanumeric characters), tracked through the
anonymous shipments API behind the official [tracking app](https://auspost.com.au/mypost/track/).
Plain HTTP answers when the request looks like the official Android app's; the TRAWL browser
service takes over when it is refused. The gateway refuses plain HTTP from server networks, so
recognition has no HTTP phase: the opt-in browser recognition reads the parcel as a lookup does,
for the consignment shapes its rules suggest Australia Post for (a location ID with a letter and
seven digits, with or without two digits before it, and StarTrack's), prepaid barcodes whose GS1 check digit
passes, and international numbers ending in `AU`. Only a dated record confirms the number.

## How it works

1. `direct`: one `GET https://digitalapi.auspost.com.au/shipments-gateway/v1/watchlist/shipments?trackingIds={number}`
   with the Android app's `AP_APP_ID`, `AP_CHANNEL_NAME` and HTTP client name, 10 s timeout. No key,
   cookie or token is sent. 401/403 is a challenge and hands over to `trawl`; 429 is rate limited.
   Direct and captured API refusals keep their HTTP status and a fixed `http_401` or `http_403`
   reason for diagnostics, without the response body or headers.
   After a 401/403, lookups with a browser service skip this step for a few hours, then ask the
   gateway again.
2. `trawl`: TRAWL opens `/mypost/track/details/{number}` (tiers 2–3, no plain HTTP) and captures
   exactly the same GET.
   - The Australia Post helper ([`australia-post-browser.mjs`](../../trawl/australia-post-browser.mjs),
     see [`trawl/README.md`](../../trawl/README.md)) reads the current public API key
     from the page's app module and makes that GET inside the browser session with
     `AP_CHANNEL_NAME: WEB_DETAIL`. The key is never pinned here, and browser state is never replayed
     over plain HTTP. The browser service remembers the key per module path, so the module is not
     downloaded twice. The GET runs in the page's execution world so DataDome's own fetch
     wrapper can verify and repeat a refused request. Capture keeps the intermediate refusal
     until that wrapper finishes and the final tracking body has been read.
   - DataDome's reply to a refused GET, or the challenge its tag then shows, names the refusal's
     kind. The tag holds the GET meanwhile without honouring the page's abort. Its slider (`t=fe`)
     is dragged once onto its target, and a pass lets the tag repeat the GET; a second slider, a
     failed drag or a read with less than 7 s left ends the read with the refusal captured and
     moves to the next route. Its block (`t=bv`) waits for another address, so the read ends at
     once. A device check (`/interstitial/`) repeats the GET by itself, so the read waits for it. A
     refusal of unknown kind waits 5 s, longer than a device check that passes takes.
   - The GET waits until DataDome's tag has had its first report answered (at most half the page's
     budget, 8 s): sent earlier, it is refused.
   - Through a proxy, which is paid by the byte, the page loads only its document, DataDome's
     requests, the GET and an app module whose key is not yet known. Images, styles, fonts,
     analytics, chat and account frames are refused, which cuts a read from about 4 MB to about
     0.1 MB. `AUSTRALIA_POST_PROXY_FILTER=off` on the browser service loads whole pages again.
   - Each lookup gets a fresh browser context that is closed afterwards. Only DataDome's cookie
     outlives it: a new visitor's first GET is refused and checked for some 5 s, so the browser service
     sends the cookie of an answered read with the next ones for up to 30 minutes, whatever their
     route. `AUSTRALIA_POST_KEEP_COOKIE=off` there stops it.

`AUSTRALIA_POST_DATACENTER_PROXY_URLS` (HTTP(S) proxies separated by spaces or commas) and
`AUSTRALIA_POST_FALLBACK_PROXY_URL` (a residential proxy) opt into more browser reads after a
captured browser challenge, cheapest first: the original route, then one of the datacenter proxies
at random, then another of them when there are several, then the residential proxy. DataDome refuses
one address at a time, and a refused or failed datacenter read ends within seconds, so the second one
costs little. Each read sends the whole browser context through its proxy.
A read another route can follow gets at most 20 s of browser time while the next read still fits after
it: answered reads take at most about 13 s, and a page that hangs on one route would otherwise hold the
whole budget. The cap holds on our side too, a second after the browser time, when the browser
service sends nothing back. A read cut short this way moves on like a challenge. A later read starts only when the
transport allowance and usable browser time remain. Missing parcels, inconclusive replies, rate limits and schema errors
take no other route. A read a proxy fails to carry, or the browser service fails on with a server
error, moves to the next route. Step telemetry names the route (`default`, `datacenter` or
`residential`), never the proxy, and does not infer an IP family.

The residential proxy is paid by the byte, so it carries a read only within a daily share:
`AUSTRALIA_POST_FALLBACK_PROXY_DAILY_BYTES`, 33 MB by default (about 1 GB a month), charged 0.15 MB a
read. The share refills continuously, holds at most a quarter of a day's share and starts with one
read, so restarts add almost nothing. While it is spent the other routes carry the reads, and a
warning is logged at most hourly.

`AUSTRALIA_POST_FIRST_ROUTE=residential` (the tracker's `firstRoute`) sends the first browser read
through the proxies, datacenter first, and keeps the original route for last. DataDome can challenge
the browser service's own address on every read for hours, so a deployment can keep that address
for the end. `AUSTRALIA_POST_FIRST_ROUTE=adaptive` puts the proxies first only for 15 minutes after
the original route was last refused or cut short, and the original route first otherwise. Refusals come in
spells, and a read after one starts with what the refusal left of the budget, so it often runs out;
outside a spell the original route answers sooner and needs no proxy request. The window is kept
per tracker instance. Without a proxy the setting changes nothing. An unknown value is read as
`default`, with one warning.

Budget: 45 s by default (max 60 s). `trawl` keeps a 15 s transport allowance and fails when less
remains. A browser read TRAWL gives up for lack of time (its deadline passed, or the page step ran
out of budget or was aborted at it) fails as `budget`, not as the service's HTTP 500; the helper's
reason names the phase the deadline reached. Once the page is open it also names the API statuses
seen, whether DataDome's first report was answered, whether the module's key was already known and
the refusal's kind. Either reply is capped at 1 MB. On the capture, 401/403 is a challenge and 429 is rate
limited; a missing capture or changed schema is an error for normal provider fallback.

## Mobile app

The [official Android app](https://play.google.com/store/apps/details?id=au.com.auspost.android)
has package id `au.com.auspost.android`; Australia Post publishes its signing fingerprint in
[assetlinks.json](https://auspost.com.au/.well-known/assetlinks.json). Its guest tracking reads the
same gateway route as the website through OkHttp, with `AP_APP_ID: MYPOST` and
`AP_CHANNEL_NAME: ANDROID`.

The gateway's DataDome protection evaluates the HTTP client and session state. The app's
OkHttp name alone does not guarantee a direct answer. The adapter replaces two `fetch`
defaults that cause refusals: `Accept-Language: *`, and the cache
headers of the `no-store` and `no-cache` modes (`Pragma`, and `Cache-Control: no-cache` or
`max-age=0`), which the app never sends. A `baggage` header also causes refusals; Sentry's Node SDK adds
it unless the consumer sets `tracePropagationTargets: []`. The app also sends an
`API-KEY` and carries the DataDome SDK, which maintains issued protection state. An API
key alone does not clear a DataDome challenge; browser verification stays in its own context.

## Notes

- Detection selects Australia Post for an article ID: an optional two-digit prefix, a
  three-character merchant location ID, nine digits, `000` and six digits. With the prefix `99`,
  only the first two of those three zeros are required: Australia Post's tracker holds articles
  ending `004` and six digits. The same holds after any other two-digit prefix, or none, when the
  location ID has a letter, which Paack's all-digit barcodes lack. The last digit is a GS1
  check digit over every character before it, a letter counting as its ASCII code, and detection asks for it. Without the prefix,
  `MA` and nineteen digits is Matkahuolto's own layout, which recognition asks Matkahuolto
  about instead, and `JJD` and eighteen digits a DHL licence plate whose serial is zero-padded. It also selects it for
  the EMS, parcel and tracked-letter S10 items it issues: C, E or L first, AU last and a passing
  check digit, since its tracker reads them abroad too. A label's whole linear barcode, `01`, a
  GTIN under Australia Post's prefix `99312650`, `91` and the article ID, reads as that article ID
  when both check digits hold, as the [label metadata](https://developers.auspost.com.au/content/apis/shipping-and-tracking/info/api-resources/generate-label-metadata.html)
  lays it out: the tracker knows the article ID. So does `R` and twenty-four digits, an ID its tracker
  lists as a domestic Parcel Post article: nothing published describes it and it carries no known
  check digit, but no other carrier's numbers take that shape and every such parcel the app has
  tracked was Australia Post's. So does a StarTrack article ID, which the label metadata gives as
  the consignment number, the product's three-letter code and a five-digit item number: the
  tracker lists it under the whole ID, and the product code and item number set it apart from
  other carriers' numbers. It only suggests Australia Post for:
  - A consignment number: an optional two-digit prefix, a location ID with a letter, seven
    digits. Without the prefix, a location ID of two letters and a digit is left out, since other
    carriers' ten-character numbers start that way. Browser recognition asks about both lengths:
    ten characters are the most common form in archived tracking links.
  - A StarTrack consignment number: three characters with a letter, then `Z` and eight digits.
  - A 22-digit barcode of a prepaid satchel, envelope or label: `00` to `03`, then digits ending
    in a GS1 check digit. Other carriers' rules take any 22 digits; the passing check digit moves
    Australia Post ahead of them in recognition. TIPSA stays first for a barcode in its layout, and
    CTT Express's prefix selects CTT Express outright.
  - Any other Australian-issued postal number, which Australia Post is asked about first. No
    public registered or letter-post item has shown that its tracker reads them.
- All-digit consignments have no rule: other carriers' rules take those lengths, and no check
  digit sets Australia Post's apart. Neither do 18-digit barcodes starting `9979`: Swiss Post's
  rule takes them, and none with scans has shown they are Australia Post's.
- The context uses `AUSTRALIA_POST_BROWSER_LOCALE` (default `de-DE`) because the pool's `en-US` and
  `en-AU` locales got HTTP 403 from the deployment network. Another network may need its own value.
  It does not affect status language or event time zones.
- The login iframe can return 403 while tracking still works; waiting for account bootstrap would
  discard usable data.
- Identity: exactly one entry must list the number in `trackingIds`, the article must match through
  `shipment.articles[].articleId`, and its single detail object must repeat the article and
  consignment IDs.
- A consignment number of one article tracks that article. One of several articles tracks as one
  parcel while they are in one state: all delivered, or every newest scan coded, worded and placed
  alike. The article that reached it last answers, with its own history. Articles in different
  states leave it inconclusive (`several_parcels`), since one delivered sibling doesn't mean the
  consignment is delivered. An exact article number selects its own history; sibling and
  shipment-wide states never classify it.
- Not-found is only the HTTP 200 entry with `status: 400`, `errorCode: 21`, `Invalid Tracking ID`,
  `Failed`. An entry with `status: 500` is the gateway failing on a reference it cannot process: it
  is inconclusive, and the browser is not asked the same question. So is a known article without
  scans (`Updating Status`), whose history is gone or never began, as for a label not yet scanned.
  It is a `NoHistoryError`, so a consumer can tell it from an outage. Empty arrays, other
  identities and other errors are schema failures.
- Each scan is classified by its own `eventCode`, then its milestone label; `statuses.json` records
  the codes. A milestone groups several scans, so codes win: an item awaiting collection abroad is
  filed under `Delivered`, a failed attempt abroad under `It's on its way`. Awaiting collection,
  attempted delivery and returns are not delivery. `Contact sender` and
  `Returning to sender` are the milestones of an item going back to the sender: a movement under
  them, even worded `In transit`, is the return on its way, an exception until the sender has it. An article summary the map does not know takes
  the newest scan's stage. A summary label groups several scans too: when the newest scan's code
  places the parcel further along the way (customs on the way in under `In transit`), the code's
  stage stands. So does it when the summary stages the parcel as that scan's own milestone does:
  `In transit` over an acceptance abroad filed under `It's on its way` says no more than the
  acceptance, so the parcel is accepted, and a consumer does not record a transit step no scan
  dates. So does `In transit` over a lodging under `We've got it`: the summary turns to it
  minutes after the lodging, hours before the parcel's next scan. And over the sender's label
  alone (`ADMIN-ER39`, `ADMIN-ER40`) the parcel is registered: the article's milestone stays
  `Label created by sender` beside that summary, for weeks when the parcel is never lodged.
  The receipt for transport to a processing facility (`DOM-0046`) is the acceptance when
  no scan moved the parcel before it; after scans abroad it is the parcel going on. An
  acceptance told after a scan that moved the parcel, such as a lodging told again the day after
  the parcel left Australia, is the parcel going on too. A customer's enquiry (`ADMIN-ER44`), filed
  under the milestone the parcel had reached, moves nothing: it keeps the stage of the scan before
  it, with the source `none`, and the newest scan other than it reads the parcel's status.
- A scan keeps both as its `provider_code`: the event code, a slash and the milestone label
  (`TTP-ER81/It's on its way`), or the code alone without a label. The parcel app's review asks
  the same map (`statusMap`) by that code, so it stages a scan as the adapter does. A scan stored
  with its event code alone is staged by a listed code, or as a delivery by the wording
  `Delivered`. Adding the label changes no stored scan's identity, which the app keys on its
  time, place and wording.
- Event time comes from `localeDateTime` (explicit offset), else the epoch-ms `dateTime`. If both
  exist and disagree, the parse fails. Events are sorted by instant.
- Scans relayed from the post abroad carry that office's wall clock labelled as UTC. When the reply
  crosses one border, they are read in the zone of the country the location names, its US state or
  Canadian province, else the foreign country's single zone. The delivering office's arrival, round and
  attempts (`INT-0032`, `INT-0074`, `INT-0036`) name the country alone: in one with several zones they
  take the zone of the state or province the delivery or the collection scan names. Otherwise the wall
  clock stays in `local_time` and sorts on the zone the reply's other scans abroad keep. The scan identity policy
  in `app.ts` (`relabelledFrom: 'UTC'`) lets such a scan take over the row stored under the label.
  The reply can list a scan abroad twice at one instant, by its town and country and by the country
  alone; the copy with the country alone is left out. The export clearance can come twice in one
  minute, to the second by its town and on the whole minute by its town and country; the copy to the
  second is left out, so the clearance keeps the whole minute that the destination post's copy gives.
- The air carrier's arrival in the destination (`INT-2164` "Landed in …", `INT-2165` "Arrived at
  postal carrier's facility in …") carries that country's wall clock under Australia's offset: on
  parcels to Europe its digits came within the hour of the destination post's own arrival scan, which
  came ten hours after it as labelled. When the scan names the destination and that country keeps one
  clock, its digits are read there. A country with several reads them on the gateway's clock, the
  one customs' arrival scans there (`INT-0030`, `INT-0031`) state or place: on a parcel to the United
  States, the landing came at the minute of customs' arrival at the gateway, on the gateway's clock.
  Its handover to the post there (`INT-2185` "Item handed over to the local postal authority") names no
  country and is read on the same clock, unless customs received the parcel in another country.
  The stored row under Australia's offset gives way to it (`matchWallClock`). Its flights and
  landings elsewhere keep their label.
- A parcel awaiting collection at a post office or locker gets that place, as its awaiting-collection
  scan (`DD-ER4`, `NT-ER4`) names it, in `pickup_point`. It keeps it once collected: when only
  deliveries follow that scan and none was left in a safe place. A delivery after another round, or
  after a notice the map does not know, gets none.
- The reply gives no address for the point, so `pickup_point` is its name alone. The anonymous address
  block is empty but for the country, which gives `destination_country`, and
  `collectionInstruction.facility` carries only the point's work-centre id and type. Lead: the tracking
  page's "View location and collection hours" opens `auspost.com.au/locate/showpop/{workCentreId}`,
  which resolves the id through `digitalapi.auspost.com.au/locations-private/v3/workcentres`; that API
  refuses a request without its `AUTH-KEY`, so the address is not looked up.
- `statusModificationDateTime` and summary milestone timestamps are not scan times (they can be hours
  off the delivery scan). `last_update` and `delivered_at` come from events.
- The estimate is the article's `timeWindow`, the slot the courier's run gives on its
  `deliveryDate` from `start` to `end` (HHmmss) at its `timeZone` offset; else its
  `estimatedDeliveryDateRange`, from its `fromDate` to its `toDate`; else the day
  `deliveredByDateISO` names. It holds until the parcel is delivered, returned or waits for
  collection. The range can be gone once the parcel is on board, and the slot is the newer, finer
  word. A slot whose `passedWindow` is set keeps its day alone. The run's countdown in `minutesAway`
  and `stopsAway`, and a slot or range in another shape, are named in `unread_estimates`, the
  countdown with its values in `unread_estimate_values`. A countdown of zero, and `onTimeStatus`
  ("Late"), name no time and are left out.
- A delivery keeps Australia Post's words, such as "Delivered - Left in a safe place"; a name after
  "signed by" in them is `signed_by`. The `addressee`, street and postcode of the address block become
  `receiver_name` and `receiver_address` when the reply fills them.
- `service_name` is the article's product (`productSubType`, such as a satchel size); its family
  (`articleType`) is not read.

## Limitations

- An article id or consignment on a parcel from China is unknown here, or shows only its label, until
  it lands. For the location IDs whose parcels [Lingdong International](../lingdong/README.md) flies
  over, detection lists Lingdong too, whose tracker has the earlier scans.
- The sender block, barcodes, access
  instructions, proof links, collection credentials and facility IDs are never kept. At most 100 of 500 events are kept.

## Testing

`npm run test:carriers:live -- carriers/australia-post`. The direct not-found runs with no
configuration; add `AUSTRALIA_POST_TRACKING_NUMBER` for the positive case and `FLARESOLVERR_URL`
for the browser tier.
