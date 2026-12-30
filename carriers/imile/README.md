# iMile

iMile delivers cross-border e-commerce parcels, mostly flown in from China, in the Middle East,
Latin America, Europe, South Africa and Australia. The catalog's countries are the ones its
[site](https://www.imile.com/en/) lists in its pages' data as those it operates in, so a forwarder's
parcel to one of them whose reference fits iMile's waybills is handed to it. Tracked through the lookup its tracking page
makes, with the China leg Cainiao's global tracker holds under the same number.

## How it works

1. `direct`: one `GET https://www.imile.com/saastms/mobileWeb/track/query?waybillNo={number}&code={code}`
   with the headers `lang: en_US` and `sign`, as the tracking page sent it. `sign` is the
   number encrypted with the RSA public key the page's script held (PKCS#1 v1.5, base64), and
   `code` is the MD5 of the number followed by a salt from the same script. Both values are the
   same for every visitor and ship with the adapter. No cookie, account or browser. The JSON
   reply has the shipment and its scans, newest first, in English.
2. `retry`: the same read once more when the first did not reach the site, or after iMile
   throttled it, a second and a half later or after the longer wait iMile names, when the wait
   and a request fit in the budget. iMile refuses a lookup that comes within about a second of
   its answer to the one before it, with HTTP 429, `TRACK_QUERY_RATE_LIMIT` and a `Retry-After`
   of 30 seconds, though it answers again a second later; recognition's read and the lookup
   after it come that close, and so do two parcels' checks. iMile counts that second from its
   answer, not from the request: a lookup sent 1.1 seconds after one that took half a second was
   refused. So the lookups sent through one fetcher, by every tracker in the process, take turns
   1.1 seconds apart and 1.1 seconds after iMile's last answer. iMile also answers an address
   only eight lookups in any minute, however far apart, and refuses the next the same way until
   the oldest of the eight is a minute old, so a ninth lookup waits for that. The wait comes out
   of the whole budget, and the request gets half of what is left, at least a second, so
   recognition's three seconds still fit a lookup waiting behind a parcel's check. One whose
   turn leaves no second for its request fails as our own pacing (`self_paced`), with the wait,
   and sends nothing. A read throttled again stays rate limited.
3. `cainiao`: once iMile has answered with scans, Cainiao's
   `GET https://global.cainiao.com/global/detail.json?mailNos={number}&lang=en-US`, read as the
   AliExpress adapter reads it, within the same pacing. For a parcel Cainiao carries out of China, it has the pickup,
   sorting, export and flight scans from before iMile's. It gets half of the time iMile left,
   at most eight seconds. A slider, a rate limit, a changed reply or a number Cainiao does not
   know is recorded with its kind and leaves iMile's answer as it is. A number Cainiao does not know
   goes unasked there for a day: most iMile parcels never passed through Cainiao, and these reads
   share Cainiao's pace with AliExpress's lookups. A record that does not name iMile, most likely
   another network's parcel once iMile has scanned it, goes unasked for six hours, as Cainiao can
   name iMile later. A host that keeps adapters' holds (`keepAdapterHolds`) keeps them across
   restarts.

- An unknown number is HTTP 200 with `"resultObject": null`, which the page reports as no data.
  A missing or wrong `sign` gets the same reply, so after an empty reply the adapter asks for a
  public sample signed the same way, at most once an hour. The sample's shipment means the
  empty reply is absence; no shipment for either sample means iMile no longer accepts the
  values, a changed reply.
- The page itself now posts `{"wayBillNo": …}` to `POST /flash/track/getTrackByOfficialWeb`,
  unsigned. It answers a known parcel's scans, but sets `captchaCheck` for an unknown number, and
  can ask for the phone's last four digits, so the signed lookup stays the route while it is
  served.
- A `status` other than `success` is inconclusive, or rate limited when its message says so. A
  404 or a redirect is a moved route. Cloudflare, in front of the site, lets the package's
  default User-Agent through.
- The shipment must echo the number asked. A partner's reference, such as `IM` and sixteen digits on a
  parcel GOFO delivers in the United States, can come back as iMile's own thirteen-digit waybill,
  which then becomes the canonical number: iMile matches the whole reference, and one a digit off
  gets no shipment. A `KW` reference on a parcel for Brazil comes back as a fourteen-digit waybill.
  A waybill asked, thirteen or fourteen digits, must come back itself.
- Recognition makes the same read without Cainiao: a shipment with scans is known, the empty
  reply is not.

## Cainiao's leg

- Cainiao's record must name iMile as the destination carrier or a scan's carrier; another
  network's parcel under the same number adds nothing. A record that names no carrier at all, as
  Cainiao's can once the parcel is on its way to iMile, is enough for an `IM0601` number, which only
  iMile issues. Cainiao never makes a number iMile's: a number iMile does not know, or knows
  without scans, stays iMile's answer.
- Cainiao relays iMile's own scans on its own clocks, sometimes reworded. iMile's first scan
  past its order record, such as a pickup, a centre or a flight, marks where iMile has the
  parcel. Cainiao's scans count up to the newest one older than that scan, comparing instants;
  a clock without a zone is taken at the earliest it can be. A scan at the same instant as one
  of iMile's, such as Cainiao's record of iMile's order, stays out. The rest go among iMile's
  older scans, newest first.
- iMile's scans, stage, status and summary stay as iMile gave them, since iMile delivers the
  parcel. While iMile has only its order record, the parcel is still on Cainiao's leg, and the
  newest scan of either gives the status.
- Cainiao's scans keep its action codes, placed in its own zones. The `imile` status map reads
  them with Cainiao's; iMile's own codes are numbers.

## Notes

- Each scan's `time` is a wall clock to the second with no zone. The page says it shows the
  recipient country's time. In a Saudi history the take-off and landing scans read five hours behind
  the clocks of the flight's own schedule line, which are China's, so the scans are Saudi time, and
  a Colombian take-off reads just after its flight's departure on Colombia's clock. A recipient
  country with one zone places every scan as an instant, and so do New Zealand, whose other zone is
  the Chatham Islands' (its delivery stations keep Auckland's clock), Australia, whose scans are all
  on Sydney's clock: read on Brisbane's, a Queensland hub's arrival would come after a consumer
  first saw it, Mexico, whose scans are all on Mexico City's: read on Mazatlán's, a delivery there
  would come an hour after a consumer first saw it, and Brazil, whose scans are all on Brasília's:
  read on their own state's, those in Amazonas, Mato Grosso and Rondônia would come up to an hour
  after a consumer first saw them. The United States spans several zones and the reply does not say
  which, so its clocks stay `local_time`, except the scans away from the country once one is placed
  abroad: those, and the scans placed nowhere before the parcel reaches the country, such as the
  order record and the take-off, are on its main clock, with `time_zone_basis` `destination`. A
  Mexican parcel's scans at iMile's Shenzhen centre read fourteen hours behind the forwarder's copy
  of them on Beijing's clock; dated by their place, they would come fourteen hours early. Ship24
  relays these digits and reads them on the same clock ([`clock.ts`](clock.ts)). They relay iMile's
  sentences without its codes, and the map reads those sentences whole, as on iMile's page.
  "Shipment received." after a centre's name comes only under the return code, so without a code it
  is the return under way. A rule scoped to iMile reads its driver's reason "Route not completed",
  relayed bare after the round, as the delay the map reads.
- A Brazilian centre's name holds its state, "RDC-BA1", which places its scans in the country with
  that `region`. No source tells its town, nor what "CDC-GU" stands for.
- The order record (`1001`) is on the recipient's clock too. On a parcel with Cainiao's leg it
  lands seconds after Cainiao's last sorting-centre dispatch, when Cainiao notifies iMile; read
  on China's clock it would come hours before that dispatch.
- A scan's description is its own sentence without the brackets the page shows. A name in 【】
  opening a scan is its centre, which the location shows, or else heads the sentence ("BOG:
  Clearance start."); the other names, and the reasons and dates in <>, keep their words. The
  `trackStage` code stages it: Delivered (`2060`) and Returned to Client (`2065`) decide whatever
  the sentence says, but for two sentences iMile files under `2060` in Brazil. "Package was returned to the sender" ends
  a return, whose round to the sender belongs to the way back. A hand-over to another carrier for the last mile
  ("Loading completed.LM vendor:安骏快递") ends iMile's own part, and the parcel goes on, in transit. The carrier it names is the
  `delivery_carrier`, followed under the number asked when that is one of its own, as a Brazilian `KW` reference is at
  Anjun Express. Return Handling Process (`1008`) is the way back, centres and drivers'
  reasons included, so it reads as a problem until a sentence says the sender has the parcel. The
  code after a third failed attempt (`2084`) gives that attempt, then the return starting with its
  reason in brackets, which reads as a problem too. Receipts and departures after either start,
  under their ordinary codes, are the way back as well: they read as the problem and carry the
  return leg, until a delivery run takes the parcel out to the recipient again. In Transit (`1002`) and Delivery
  (`1003`) cover flights, clearance, centres, delivery runs and drivers' reasons, which the
  sentence tells apart. A receipt at a centre (`2004`) is the acceptance when only the order
  record comes before it and Cainiao's leg shows no earlier movement; after a flight it is the
  first centre in the destination country, in transit. A booked delivery day and a stock count
  move nothing, and so does the recipient choosing to collect the parcel; a sentence asking them
  to collect it at a named point with their pickup code means it waits there, not that it was
  delivered. A flight booked for the parcel, with its planned clocks, is still to come: a row that
  only books one is left out, and a scan it follows keeps its own words. Some scans come without a
  code. "Traffic, Strike, Bad weather" is a failed attempt on a delivery run and a delay under In
  Transit, before the parcel reaches its delivery office. The end of an attempt ("Delivery attempt
  finished") after the driver's reason is that attempt, not another, and keeps its stage; alone
  it is the failed attempt. A round that ended before it reached the parcel ("Route not completed",
  "DA Lack of capacity", "force majeure") tried no door: it is a delay, and the attempt's end after
  it shows as the parcel back at the delivery station.
- Delivery runs keep the driver's phone ("You can contact him by clicking +966 …"), also given as
  `courier_phone`, in brackets after a sentence worded in another language, and lose iMile's customer service hotline or bracketed contact ("(iMile Customer Service, Tel: …)"). A station that names the driver as it gives them the parcel
  ("Dispatch assigned to DA (DA：…, Tel：…)", in Peru) gives `courier_name` and `courier_phone` for the round
  right after it, not for a later one, which can be another driver's. Brazilian deliveries and returns lose iMile's
  support contacts, and a hub's handling scans ("Bag/Pallet[…]is offloaded.Trunk UUID …") lose
  the staff member they end with ("The Operator is …") and the bag's and the trunk run's own numbers; a row stored
  with them or with that contact keeps its place once read without it. A delivery keeps who took the parcel in its wording, and the delivery scan's
  receiver ("Self", "Family", a name) is the signatory. A receiver type naming where the parcel
  was left ("Mail box", "Parcel locker", "Front door") is not one but the `delivery_note`; a "Reception" is. A delivery has no location:
  its station is the depot the courier set out from, not the place the parcel reached. The
  proof-of-delivery photos some countries link are not kept.
- With `lang` set to `es_MX`, `it_IT` or `pt_BR`, the reply words its scans in Mexican Spanish,
  Italian or Brazilian Portuguese; German, French and the other European languages get no scans.
  The adapter asks in English, which the map reads, and words each scan for a reader of Spanish,
  Italian or Portuguese with iMile's own sentence from [`language.ts`](language.ts). At one time
  and place, a scan worded in one language takes over the row stored in another
  ([`identity.ts`](identity.ts)). A sentence iMile translates wrongly keeps its English: the Italian
  driver assigned says a delivery day was set, and the Spanish and Italian clearance start read as a
  settlement and an eviction. These languages drop a delivery's receiver type, so a delivery that
  tells who took the parcel or where it was left keeps the English that says it, whose scan
  template words it for every reader. The scans of Cainiao's leg take Cainiao's own sentence
  for the step ([`aliexpress/language.ts`](../aliexpress/language.ts)), and at one time and place
  such a scan is the same step stored in English.
- `country` is iMile's own three-letter code, mostly ISO's, though `KSA`, `UAE`, `RSA` and `BIH`
  (Bahrain) are its own. It becomes `destination_country`.
- `lmWaybillNo` is the last-mile carrier's number, which the page shows for US parcels. The reply
  names no courier for it, so it hands the parcel on only when detection names one carrier for it
  with high confidence, such as DHL's for a German parcel.
- The day a booking scan names ("Shipment is scheduled to [day]") is the expected delivery, until
  a failed attempt, a problem or the end follows it, or a newer scan is on a later day. The
  scan itself moves nothing: after a failed attempt it books the new round, and the attempt stands.
- The page asks `/saastms/mobileWeb/getLatestDeliveryDate` for an estimated delivery date. The
  answers seen were empty, so the adapter does not ask.

## Limitations

- No estimate before iMile books a delivery day, no weight or service, and no delivery time as an instant.
- Cainiao has no record of the parcels it did not carry, such as other marketplaces'
  thirteen-digit waybills, and still gets asked. Its departure scan can sit beside iMile's
  take-off scan for the same flight. In a country with several zones, unless iMile has a scan
  placed abroad, the Cainiao scans in the fourteen hours before iMile's first stay out, and its
  record of iMile's order stays in.
- The tracker also answers marketplace references with CNBR and AP prefixes, which belong to
  the sender's logistics partner. The adapter tracks one filed under iMile, while detection
  names AliExpress for them.

## Numbers

iMile's own waybill numbers are thirteen digits. Most are a 6, the day the waybill was made as
month, day and two-digit year, then six digits: every sample was reported days or months
after its date. `imile-2` suggests iMile for that layout, with years from 24, at low confidence.
Other carriers' thirteen digits are a bare counter that can fit it, Korea Post's domestic
parcels among them, so the tracker has to confirm the number. Every parcel seen in the layout
was iMile's, so detection lists iMile first, ahead of the country hint, and keeps the others as
candidates. The waybills that start with 3 show no such date. Most thirteen-digit numbers from 3
the app tracked were iMile's, but FAN Courier's AWBs and other carriers' counters start with 3
too, so `imile-5` suggests iMile for them at low confidence, without listing it first, and
recognition asks its tracker. The ranges of its Australian, New Zealand and Colombian waybills
were nobody else's among them, so `imile-8` lists iMile first there. Its Italian parcels also carry `IM` and fourteen digits, which
iMile calls their waybill number. Every sample starts `IM0601`, so `imile-3`
names iMile for that prefix. No other carrier's rule takes the layout, and `imile-1` suggests
iMile with low confidence for other prefixes. Other Italian parcels carry fourteen digits of a
counter that went from 49 to 50: iMile's own tracker answers them on both sides with their
history, though no public page shows a whole number in that layout. Fourteen digits are shared
with DPD, BRT and others, and Turkish carriers' numbers can start with 49 too, so `imile-4` only
suggests iMile. Every parcel the app tracked in that layout was iMile's, so detection lists iMile
first, ahead of the country hint, and keeps the others as candidates. GLS's numbers can start
with 504, so from there on `imile-10` offers iMile without listing it first. Parcels for Brazil can also carry `KW`, thirteen digits and
`BR`, a reference iMile's tracker answers with its own waybill. Anjun's parcels carry it too, so
`imile-6` only suggests iMile and recognition asks both. Parcels for Spain can carry `SE`, two
letters, ten digits and `YQ`, a sender's reference iMile's tracker also answers with its own
waybill. It is a JS Express waybill without its J, which JS Express's tracker holds from China on, so
`imile-7` only suggests iMile and recognition asks both. Parcels in Brazil can carry nine bare digits from 188, which
iMile's tracker answers with its own waybill too. Nine digits are printed everywhere, so
`imile-9` is `servedCountryLookupsOnly`: recognition asks iMile about them only for a lookup from
one of its countries. The samples and their sources are in [`numbers.json`](numbers.json).

## Links

The tracker on `imile.com` opens one parcel at `/<country>-<language>/track` with the number in
`?waybillNo=`. The form on the English page builds that address.

## Testing

`npm run test:carriers:live -- carriers/imile`, with `IMILE_TRACKING_NUMBER` and optionally
`IMILE_UNKNOWN_NUMBER` set outside the repository. `IMILE_CAINIAO_TRACKING_NUMBER`, a parcel
both iMile and Cainiao have scanned, checks Cainiao's leg.
