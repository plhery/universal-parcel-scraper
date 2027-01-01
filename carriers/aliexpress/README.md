# AliExpress / Cainiao

Cainiao is Alibaba's logistics network and carries the international leg of most AliExpress
orders. It rarely does the last mile: it hands the parcel to a local post or courier and publishes
that partner's number when it has one. The catalog recognizes Cainiao's `DOFR…HD` and `CNFR…HD`
shipment numbers and its `CNG` numbers with fourteen digits, which Cainiao's tracker answers and
no other carrier issues. A `DOFR…HD` number typed with a slip in its letters, as `DOF…HD`, is read with
them right ([`letterSlips.ts`](../../core/detection/letterSlips.ts)). It also recognizes the numbers [Maersk
eCommerce](../maersk-ecommerce/README.md) gives Cainiao's parcels in the United States,
`1MCAINIXX` and ten digits, which open with Maersk's code for Cainiao: Cainiao's tracker follows
them through Maersk's leg. It recognizes `AP` and fourteen digits as well, and `CNBR` and eleven
digits for a parcel to Brazil: no other carrier prints these layouts, and every parcel seen with
them was AliExpress's. `AECA` and fourteen digits is AliExpress's reference for a parcel to
Canada: Cainiao's tracker follows it from the warehouse in China, and Intelcom's tracker answers it
for a parcel Intelcom delivers. Detection names
AliExpress, whose tracker holds the whole journey. Detection suggests AliExpress for Cainiao's
other references, such as `CNUSUP` and `LP` with fourteen or seventeen digits and `CN` with a date
and six digits, and suggests it first for a postal-format number ending in `TY`, `MI`, `XX` or
`GO`, suffixes that name no country and that Cainiao gives AliExpress parcels. Detection does not
select the last-mile carrier.

## Partner numbers

AliExpress often gives the buyer the delivery partner's number while the parcel is still on
Cainiao's leg. The partner does not know the parcel yet, so only Cainiao's tracker answers for that
number. Detection suggests AliExpress for the partner shapes with such a lookup on record, for
example SDA's thirteen-character waybills in Italy, and recognition asks Cainiao beside the
partner. GOFO's `GFUS` waybills in the United States are GOFO's from the label, so detection
names GOFO and lists AliExpress in `origins`; while GOFO holds only the label, the tracker asks
Cainiao, and its movement files the parcel under AliExpress with GOFO proposed. GOFO Italy's
`GFIT` waybills whose check digit holds do the same: Cainiao's tracker followed one from China
while GOFO Italy held only the label. UniUni's `UUSC`
numbers list AliExpress in `origins` the same way: Cainiao's tracker follows them from China, and
UniUni lists one it has not received as invalid. SpeedX's `SPX` numbers with a three-letter hub
and twelve digits do too: Cainiao's tracker follows them from China while SpeedX holds only the
label. JiaYou Express's Canadian references, `JY`, two digits, `CAA0`, a letter and nine digits, list AliExpress in `origins` too: detection names JiaYou,
whose tracker follows them from China, and Cainiao's tracker followed one from Yiwu while UniUni,
which delivers them in Canada, did not know it yet, so Cainiao's answer for a parcel bound for
Canada proposes UniUni. GFS Express's `CGD` waybills list AliExpress in
`origins` too: Cainiao's tracker follows the AliExpress orders GFS delivers in Saudi Arabia from
China, with more scans than GFS's own leg. Ecoscooting's 18-digit labels and `CNESP` and `CNPRT`
references list AliExpress in `origins` too: Ecoscooting lists a parcel without scans until it
takes it over, days after Cainiao's tracker began to follow it from China under the same number.
J&T Express Mexico's `JMX` waybills list AliExpress in
`origins` as well: Cainiao's tracker follows the AliExpress parcels J&T delivers in Mexico from
China, before J&T lists them. So do postal items of the series its tracker answered from China on, while
the post that numbers them knew nothing: La Poste's `LV…FR`, Correios' `NN…BR`, PostNL's `CH…NL` and `LR…NL`,
Swiss Post's `LW…CH`, Emirates Post's `LA…AE`, Royal Mail's `QP…GB` and YYpost's `YY…CN`, and FIRST LINE's
`1ST` and eleven digits. Detection also
suggests AliExpress for `HRBC` and ten digits, numbers universal providers file under YFH and Cainiao: Cainiao's tracker answered
one, YFH's did not know it and Ekart's knew neither. The forwarder's `HRBZ` series gets the same suggestion: Cainiao's
tracker followed one to its delivery. It suggests AliExpress for `SK0SCZD`, ten
digits and N as well: Cainiao's tracker followed such a number from its warehouse in China. So does `RN` or `RS`, ten digits and `Y`: Cainiao's
tracker followed such numbers to Israel and South Africa. Israel Post knows those that reach it.
So is `SH`, twelve digits and `PE`: Cainiao's tracker followed such a number from its warehouse
in China to Peru.
So is `DSVP`, a letter and nine digits: Cainiao's tracker followed such numbers from China to
Israel.
So is `AENM` and ten digits: Cainiao's tracker followed such a number through export customs in
China. So is `AETH`, ten digits and `DDP` or `DY`: Cainiao's tracker followed such numbers
from China through import customs to the delivery round, one of them to Thailand.
So is `ZB`, three digits, `LGG` and ten digits: Cainiao's tracker followed such numbers from
China through import customs to delivery while 17TRACK had no history for them. So is `MGR`, two
letters, ten digits and `YQ`, beside Meest: Cainiao's tracker followed such a waybill from its
sorting center in China as Meest registered it for delivery in Ukraine, so the answer hands the
parcel on to Meest there. So is `BR`, nine digits and `MG`, beside Morning Global: Cainiao's tracker
follows such a waybill from its warehouse in China, before Morning Global has it, to its delivery
abroad. So is `JJD00022` and eleven digits, the plate of InPost's UK network, after InPost: Cainiao's
tracker follows such a parcel from the warehouse in China while InPost knows it by its creation alone.
Sixteen digits opening with `694788` are suggested too: Cainiao's tracker
followed such numbers from its warehouse in China to Pakistan and the United States. So are
Ecoscooting's 18-digit labels for Las Palmas, from `35`: Ecoscooting lists them without scans while
Cainiao's tracker holds the parcel. So are ten digits from `378` to `389` whose last is the rest of
the first nine divided by seven, [Blue Express's](../blue-express/README.md) service orders for
parcels to Chile: Cainiao's tracker followed such numbers from its warehouse in China while Blue
Express did not know them. DHL Express's waybills pass the same check, so this stays a suggestion.
The rules are in [`carrier.json`](carrier.json) and their
evidence in [`numbers.json`](numbers.json).

Once the parcel has crossed the border both know the number. It is one journey, so recognition
files it under AliExpress, which holds the scans from before the border, instead of leaving the
choice to the user. The result then proposes the partner as a hand-off: the one carrier at home
in the destination country whose rule fits the number, else the one the number names that delivers
there from a home elsewhere, as InPost does in the United Kingdom: Cainiao tells the first scans of
the last mile there, InPost all of them to the door. A consumer adopts it when it reports the
parcel. The `RTZ`, `FMP` and `APT` numbers of parcels for Italy are labels around a Poste
Italiane code: Poste's tracker knows the thirteen characters after the letters, so the hand-off
asks it about those ([Poste Italiane](../poste-italiane/README.md)).

Cainiao's tracker also follows partner numbers in shapes no rule suggests it for: most plain digits, or
a format another carrier's rule claims with high confidence. For those the user picks AliExpress
or pastes a `global.cainiao.com` link. A high-confidence format, such as Ecoscooting's `CNPRT`
references, names the hand-off partner when that carrier delivers in the destination country, so
a consumer can keep a parcel filed under it and show Cainiao's answer as the earlier leg.

## How it works

1. `direct`: one keyless GET to `https://global.cainiao.com/global/detail.json?mailNos={number}&lang=en-US`,
   the JSON behind the consumer page, with that page as its Referer: the feed refuses a request
   another site refers. No session, cookie or token. 10 s budget, no fallback tier.
   A `DOFR…HD` or `CNFR…HD` number that feed does not know, or holds without a scan, is asked
   again, in the same budget, at
   `https://track.cainiao.com/coe/trace/queryDetail?mailNos={number}&lang=en-US&language=en-US`,
   Cainiao Express's own tracker behind `track.cainiao.com/orderTrack`. It answers the same module
   shape inside `data`. Its scans win; without any, or when it fails, the first feed's answer
   stands.

HTTP recognition uses that same feed for ambiguous references. Matching shipment
activity confirms the Cainiao tracking leg; an empty internal pending module does not.

## Handoff

- The partner number comes from `copyRealMailNo`; only when that is missing or malformed is it
  extracted from the display prose in `realMailNo`. It is returned as `delivery_tracking_number`,
  with `destCountry` as `destination_country_name` and, when it names a country, `destination_country`. A reference equal to the queried number
  is omitted so it cannot create a handoff back to the same identifier, and so is one of
  Cainiao's own numbers, such as the `CNG` number it gives beside an Ecoscooting `CNPRT`
  reference: it names no partner, and would hide Ecoscooting's hand-off. Cainiao can follow the
  country with the recipient's town after a comma: that town is their address when the record gives no other.
- Without a partner number, the carrier Cainiao names in `destCpInfo` is returned as
  `delivery_carrier` when it delivers in the destination country and the number is in none of
  Cainiao's own formats nor in one a rule claims with high confidence. Cainiao follows a Blue
  Express order by its plain digits that way and names Blue Express, but leaves the destination
  scans without the places Blue Express's tracker shows, so the hand-off asks Blue Express about
  the same number.
- The host decides whether to hand off to the partner; see [`docs/ROUTING.md`](https://github.com/plhery/delivery-tracker/blob/main/docs/ROUTING.md).
  Checksum-valid `L…CH` numbers keep a Swiss Post confirmation probe unless Cainiao names another
  destination. The destination label only restricts that probe; it never picks the operator.

## Notes

- The endpoint can return several modules. Only the one whose `mailNo` equals the requested
  number is read; anything else is a `SchemaError`, because showing a stranger's parcel is worse
  than an error. Cainiao can answer a number it holds nothing for with an empty external record
  under another id, with no status or scan; that says only that it has no record of the number
  asked, so it is `indeterminate` with `portal_not_found`.
- The newest `latestTrace.actionCode` decides the status. The parcel-level `status` token
  (`DELIVERED`, `CLEAR_CUSTOMS`, `transport`…) has no stable vocabulary, so it is only a fallback
  when no action code exists, and an unknown token before any scan states no stage. The
  action-code map started from the MIT client [ha-cainiao](https://github.com/ha-parcel-integrations/ha-cainiao).
- `GTMS_STA_SIGNED` means a pickup station signed, not the recipient: it maps to
  `ready_for_pickup`, never `delivered`. A pickup point's own delivery scan, `GSTA_SIGN`, is the
  recipient collecting the parcel.
- `GTMS_DEL_FAILURE` is a missed delivery: the parcel is an `exception` at the `failed_attempt`
  stage, as Cainiao's last-mile gateway also reports it for [Ecoscooting](../ecoscooting/README.md).
  `GTMS_RE_DELIVERING`, "A new delivery attempt is ongoing", relays the courier's missed delivery
  without a failure scan of its own, so it is a failed attempt too.
- Each scan is staged by its own action code, so pickup availability stays distinct from the
  delivery round after collection. The destination's customs entry, the import clearance's start and
  a delay in it (`CC_IM_EXCEPTION`) remain customs until release. Export clearance runs at the departure hub before the parcel
  leaves the country, so it is in transit. Collection by the origin carrier is acceptance. A partner accepting the parcel after the
  hand-off (`GTMS_ACCEPT`, `SL_ACCEPT`, `LH_POST_COLLECTION`) stays in transit.
- An empty module is not-found only when `mailNoSource` is `EXTERNAL`. Otherwise the seller has
  not shipped yet and the parcel stays pending at the `registered` stage; a 404 would make the sync
  give up on an early parcel. Neither that stage nor a seller token such as `SELLER_PREPARING`
  before any scan comes with a time, so a consumer that dates stages dates it when it first sees it.
  The status text is then Cainiao's wording of the token (`statusDesc`), else the token.
- `DOFR…HD` and `CNFR…HD` are Cainiao Express's home-delivery numbers in France. In the `901`
  series the thirteenth digit checks the nine before it, with S10's weights and a 1 for the
  ninth, and detection asks for it; a number of another series is not checked. Partners such as
  4PX and [WanbExpress](../wanbexpress/README.md) hand their own parcels over under them, and
  AliExpress's feed does not hold those, or holds only a seller's record awaiting dispatch while
  Cainiao Express delivers the parcel. Cainiao
  Express's tracker holds them from the moment it receives the parcel; before that only the partner
  knows the number. So a home-delivery number neither tracker knows is `indeterminate` with the
  reason `portal_not_found`, not not-found. Cainiao Express's history starts at its own hub, without
  the partner's leg.
- Scan time is `timeStr` (local wall clock) plus `timeZone` (`GMT+2`, `GMT+8`…). `timeStr` alone
  would be read as UTC, the catalog timezone. The epoch `time` field is not the instant: it treats
  `timeStr` as Beijing time even for European scans.
- Cainiao can label a delivering carrier's scans (`GTMS_…`) `GMT+0` whatever clock their digits are
  on. Into Spain and Italy the digits are local: read as labelled, some scans came after the read
  that returned them. Into Canada they are Eastern time, five hours before the instants Dragonfly's
  own tracker states. Such a scan is read on the clock of the town it names, else on its country's
  main one, with `time_zone_basis: destination`; Ecoscooting's tracker confirms the Canary Islands'
  own clock. The United Kingdom and Portugal are read the same way. In Portugal a pickup point's own
  scans (`GSTA_INBOUND`, `GSTA_SIGN`) can be on Spain's clock under that label: they go back an hour, as
  [Ecoscooting](../ecoscooting/README.md)'s do. Everywhere else the label
  stands: into Ukraine, Nova Global's tracker gives customs and local scans at the labelled
  instants, and into Saudi Arabia Cainiao labels another scan of the same step `GMT+3`, at the same
  instant. Customs scans keep their label, but for Switzerland's.
- Cainiao can file one step of the delivering carrier under two actions seconds apart and label one
  of them `GMT+8`: into Spain, the arrival at the sorting centre `GMT+8` beside the acceptance
  `GMT+1` of the same second. The scan labelled `GMT+8` takes the other's label.
- Into Switzerland, customs' scans can keep summer's `GMT+2` in winter, each at the very second of a scan of the
  delivering carrier labelled `GMT+1`: they take that label.
- Into Canada, the flight out of China (`LH_DEPART`) can be labelled `GMT-5` though its digits are China's: read as
  labelled, it came half a day after the read that returned it. A departure with a label of the Americas takes the
  `GMT+8` of its handover to the airline (`LH_HO_AIRLINE`), unless the parcel landed in between.
- Cainiao's own notices (`LAST_MILE_ASN_NOTIFY`) carry no `timeZone`. Their epoch
  keeps milliseconds that `timeStr` cannot hold, so the epoch is the recorded instant and `timeStr`
  its Beijing rendering: such a scan is read at `+08:00`. Any other scan without `timeZone` keeps its
  raw text, because a whole-second epoch may only be a reading of that text.
- The flight out of the departure country (`LH_HO_AIRLINE`, `LH_DEPART`) sometimes comes at
  exactly midnight, on a day that can precede export clearance. That is the flight's planned day,
  so it is kept as a date in `local_time`; a flight with any other time keeps it. A flight so dated
  that the answer lists before a timed scan at the departure hub, export clearance among them, is
  the flight the line booked: the parcel was still at the hub, so it is a planned step
  (`planned_events`), not a scan.
- `globalEtaInfo` holds the estimate as epoch milliseconds, a number or digits: `deliveryMaxTime`
  is the expected delivery and `deliveryMinTime` the start of the window, each read as its UTC day,
  until the parcel is delivered, goes back or is cancelled. A window with one bound is that day. Cainiao Express's tracker
  gives no estimate.
- Each event keeps its action code as `provider_code`. Unknown action codes leave the event without
  a stage; the sync classifies the wording and records it, with the code, for review. `statusMap`
  answers the review by code, and by wording for the four codes the queue held before events kept
  theirs.
- Cainiao's notices have no stage of their own (`pending`, `stage_source: none`), so they add no
  step: its advance notice to the courier that delivers the parcel ("Last-mile delivery forecast",
  sent seconds after a scan and naming no delivery date, so no planned step), a changed order, a
  changed delivery address ("Address Updated", at the minute of a failed attempt) and a transit
  sorting center's failed inbound. When one is the newest row, the parcel's status is
  that of its newest scan with a moving stage, and the notice stays the last update. A notice
  worded only by the placeholder "Carrier update" leaves that scan's wording as the headline. The
  advance notice worded so shows Cainiao's wording for it, "Last-mile delivery forecast".
- On the line into Brazil Cainiao copies Correios' receipt at its international centre twice at
  the same second: as the local carrier's acceptance and as an import clearance start, even when
  Correios cleared the parcel hours before. That start has no stage of its own either; the
  acceptance carries the step.
- The destination can open its import clearance while the parcel still waits at the departure
  hub, its entry filed before the export clearance or the flight. On a line with export scans, a
  start before the departure, the arrival or customs taking the parcel in has no stage of its own.
- The global feed has no place field. It writes a scan's town in brackets before the standard
  wording, `[Town] Out for delivery`, in every language. That town becomes the location and the
  wording keeps the rest, and the event's `original_description` the wording as it came. A
  bracket holding other digits than a trailing postcode, fewer than three letters, a name in
  capitals with fewer than five letters and one word, or a carrier the module names stays in the
  text, unless it names a country. Explicit numbered arrondissements of Paris, Lyon and Marseille are accepted even in
  uppercase. Cainiao Express's tracker puts a town or a country code in `location`, read when the
  wording has no bracket by the same rule, except that a name in capitals alone is none there. A bracket can name the country first,
  `[USA,Example City]` or `[ES,Town 00000]`: the location is then the town, with a trailing
  postcode, followed by that country. A US town can come with its state and ZIP code, `[Town, CA 00000]`, and keeps
  them, as USPS writes its places. A bracket can also name a country alone, `[ES]` or `[Spain 00000]`, which puts
  the postcode first so the country stays last. A country code a state shares is written out
  ("Canada"). Otherwise the location is the town alone. A bracket with no letter or digit, as
  `[{}]`, is the town left unfilled: the wording drops it and the scan has no place. A Brazilian delivery centre can
  come as its whole record, `[{facilityCode=…, province=SP, city=São Paulo, …}]`: the location is its town and state.
  A town with its state's code alone, `[Guarulhos,SP]`, is the location with that state in Brazil and Australia, and a
  town between its country and its region, `[China,金华市,浙江省]`, keeps both.
- On a parcel to Russia Cainiao relays Russian Post's operations in Russian, `[CN 101000] Прием`, all under its code
  `VISIBLE_UNKOWN`. [Russian Post](../russian-post/README.md)'s own map stages them by the operation and its attribute, with
  two differences: the post's acceptance follows the parcel's own, and an office of exchange is a stop on the way, so
  both are in transit. After a relayed return operation (`Возврат`) the scans are the way back to the sender, as with
  Russian Post: a hand-over there is the parcel returned, also when it is worded as one to the addressee. The bracket
  names the office, by its postcode and country or by its UPU code.
- In the United States a scan's offset follows its site, so the place lookup can tell
  same-named towns apart by it.
- Some steps, the transit sorting centers' scans and the last-mile notice among them, have the
  placeholder "Carrier update" as their standard wording. Their own wording (`desc`) is shown
  instead when they have one.
- The last-mile gateway's failed round, and some couriers', have a standard wording without a
  reason ("Delivery Failed") while their own wording gives it, in brackets after a sentence or as
  the courier's note alone: the scan is worded with both.
- A recipient's own return has a number of its own and stays in their country. Its scans come under return
  codes (`RT_CARRIER_PICKUP`, `RT_SIGNIN`), and its "Package delivered" is the return warehouse signing for
  it: the parcel reads as returned, not delivered.
- The return leaving the consolidation warehouse comes worded as an unfilled template key and
  the return's number. It is shown in Cainiao's wording for the same return leaving the warehouse.
- Rows under a `_CALLBACK` action worded "Operate success" or "preMainCode:…" are answers between Cainiao's
  systems and are left out: the leg's real scans stand beside them. The site's record in JSON and the phone number
  some delivering carriers leave after their words are cut.
- Standard steps are worded in the reader's language for a reader of French, German, Spanish,
  Italian or Portuguese. The feed words them for its `lang` (`fr-FR`, `de-DE`, `es-ES`, `it-IT`,
  `pt-BR`); the adapter asks in English, which the map reads, and words each step from Cainiao's
  own sentence for its action code in [language.ts](language.ts), taken from its replies in each
  language. A delivering carrier's own wording under a standard code stays as it came. The
  Portuguese is Brazil's, since Cainiao's Portuguese for Portugal words the arrival at the
  linehaul office as one in the destination country. Left in English: translations that name
  another step, such as the export clearance worded as any clearance or an inspection, and the
  handover from the linehaul office worded as a delivery. The identity policy reads a worded step
  as its English, so a scan read in two languages keeps one row.
- The app scan-identity policy reconciles extracted towns, a placeholder's replacement, a failed
  round's added reason and corrected milestones at the same instant. A replacement requires the same action code and place,
  whatever the stage, and stage corrections a matching action code, wording and place. The
  consumer requires unique matches to update the stored scan.

## Limitations

- Undocumented, keyless endpoint. Failures surface as sync errors; nothing retries them.
- Cainiao sometimes answers with Alibaba's slider page instead of the JSON, for about an hour. Most
  of these spells begin with the seventh read an address sends within a minute, a few with reads
  that are spread out, and reads met by the slider do not lengthen one. The adapter does not solve it: the read is a `challenge`, and for the next
  fifteen minutes a read fails as `rate_limited` with the reason `self_paced` and the wait, without
  a request. The first read after them starts another pause when it meets the slider too. A consumer
  should ask its universal providers meanwhile, as one spell can follow another.
- A transport sends a host at most six reads in any seventy seconds, so that a seventh sent as the
  first leaves the window reaches Cainiao over a minute after it. A read past that waits for its turn
  when the lookup has the time, and otherwise fails as `self_paced` too. The pauses and the cap hold
  for every tracker sending through the same fetcher, recognition and iMile's reads of Cainiao's leg
  included. A host that keeps adapters' holds (`keepAdapterHolds`) keeps them across restarts, for
  every transport. The process before can go on reading while a deploy hands over, and neither knows
  what the other sends: the new one sends nothing for two minutes, until the old one's last reads
  have left the window. The catalog asks for a refresh at most every half hour, and
  an hour after a failed one, out for delivery included.
- Cainiao also answers some reads with a redirect, in spells of a few minutes that end on their own
  however few reads go out. Such a read starts no pause: one would hold back more reads that load
  than it spares. A redirect to the slider is a `challenge`, and any other a `transport` failure
  that names its target's host and path, without the query.
- Scans without a bracketed town have no location. Customs, line-haul and pickup-point scans carry
  none.
- No pickup point: the scans do not name it, and the card of a waiting parcel (`pickUpGuideDTO`),
  which has places for a shop's address, hours and deadline, only links AliExpress's guide to pickups.
- The page's `mailType` tag becomes the service: "Economy" shipping has no scans once the
  destination's carrier has the parcel.
- At most 100 scans are kept so longer journeys retain their origin events. The recipient block
  (`receiverName`, `receiverAddress`) gives `receiver_name` and `receiver_address`; proof-of-delivery
  links are never read.

## Testing

`npm run test:carriers:live -- carriers/aliexpress` needs no env vars. It checks
not-found with a synthetic number, and handoff extraction on two public examples in `numbers.json`:
one keeps the partner's number, the other names no partner for a number of Cainiao's own.
`CAINIAO_TRACKING_NUMBER` adds a private shipment lookup through automatic detection, and
`CAINIAO_EXPRESS_TRACKING_NUMBER` a home-delivery number a partner handed to Cainiao Express.
