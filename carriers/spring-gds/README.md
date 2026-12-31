# PostNL

Dutch S10 numbers ending in `NL` and PostNL's `3S…` barcodes, tracked through the keyless
API behind `postnl.post`, and for a `3S` parcel sent within the Netherlands, or an item posted
there for abroad, through PostNL's domestic tracker with its delivery postcode. The folder id stays `spring-gds` (PostNL's
international subsidiary, formerly Spring Global Mail, a name providers still give it) because
stored parcels, the detection corpus, the published contract and the native catalog all carry
it; everything user-facing says PostNL.

## How it works

1. `domestic`: only for a `3S` barcode of 13 or 15 characters, or of 14 with a four-letter
   customer code, or for a valid S10 number, given with a Dutch postcode, or with another
   country's postcode and that country (`postcodeCountry`). A GET to
   `jouw.postnl.nl/track-and-trace/api/trackAndTrace/{barcode}-{country}-{postcode}`, the request
   PostNL's own tracking page makes, with the postcode sent without spaces or hyphens: the page
   splits that key on hyphens.
   - PostNL answers a postcode under the wrong country as it answers an unknown barcode. So a
     postcode only one country writes that way (`1234 AB`, `1234-567`) goes with that country,
     whatever country came with it, and one with too many or too few digits for its country is not
     sent: the lookup asks for the postcode again.
   - The reply keys parcels by barcode under `colli`; only the entry whose `barcode` equals
     the requested number is read. An empty `colli` answers an unknown barcode and a wrong
     postcode alike, so it stays inconclusive and the next step runs. So does any other
     failure of this step: it gets at most half of the budget.
   - `observations` come newest first with a stated offset, an `observationCode` kept as
     `provider_code` and an English `description`. They are a selection: PostNL's page
     shows the rest, kept oldest first under `analyticsInfo.allObservations`, which holds
     the crossing of the border of a parcel bound abroad, its weighing at the exchange office,
     a second receipt and the delivery. The adapter reads both lists, once each scan, unless
     the analytics list has another shape, and leaves out the notes on whether the delivery
     can still be changed and on a new estimate, and the PIOS notice, the RCS notice and an
     observation labelled `empty` or without words, which say nothing to a reader. The check of the postage paid,
     in the receipt's second, reads as the acceptance. The notice of a new delivery time, the
     recipient's change of the delivery (`A94`), which can come while PostNL still expects the
     parcel, and a parcel locker's, machine's or outlet's reminder to collect the parcel have no
     stage, and the summary keeps the stage of the scan before them. `isDelivered` says the delivery happened and
     `deliveryDate`, when present, dates it: the observation at that instant reports it, or
     the adapter adds one. The status phase alone is not read as delivered, because it
     already reads so while a parcel waits at a pick-up point. The driver taking a parcel to a
     PostNL point after a missed delivery, or in place of a full parcel locker (`J42`), reads in
     transit (`J55`), and handing it over there (`J21`, "Transferred to pick-up location") as
     ready for pickup. The depot's planning desk holding the parcel after a missed delivery
     (`J30`, "Shipment held by Planning Desk") names no problem and reads in transit. An announced
     parcel without observations is kept as a summary.
   - An acceptance after an earlier one, such as a second `Shipment received by PostNL` a day
     later or the receipt after a parcel machine drop-off, reads in transit: PostNL received the
     parcel again in its network, so the parcel does not step back after a notice read in transit.
   - `eta` is the delivery slot from PostNL's page. `Specific` has a start and an end with
     offsets, `WholeDay` gives the day only, and `MultipleDaySpan` runs from one day's midnight
     to a later day's 23:59:59, read as those days. PostNL keeps it after delivery and at a pick-up
     point, so the adapter drops it then. Other types go to `unread_estimates`, with their type and
     dates, when they carry a start or an end; `Unknown`, without either, is no estimate. Its
     `minutesOverdue` is the time since the slot's end when PostNL answers, which the slot
     already says.
   - `retailDeliveryLocation` names the PostNL point, parcel locker or point abroad PostNL's page shows, with its address: it is the
     `pickup_point` while the parcel waits there, and after the delivery when the reply says it was collected
     (`isPickedUpAtRetailLocation`). It comes as soon as the parcel is bound for the point, which is not read yet then. The
     international tracker names no point, so an item only it answers for has none.
   - The reply names the recipient and their address, the sender, and the weight and size PostNL
     measured, in grams and millimetres; all are read, except the sender's address.
     Errors leave out the request address, which holds the postcode.
   - An S10 number PostNL issued (ending `NL`) is on both trackers: the international one
     has the item's way to PostNL and abroad, the domestic one its handling in PostNL's
     network with the estimate. Once the domestic tracker answers, the international one is
     asked too, for 8 s at most, and its scans are added, so its history and later scans
     are not lost; if it does not answer, the domestic answer stands alone. A domestic
     receipt after an international scan that moved the item reads in transit, and the
     summary follows the tracker with the newer scan. A 3S parcel bound abroad, in the
     format the international tracker reads, is asked of both for the same reason. Another
     post's S10 number is asked of the domestic tracker alone.
2. `direct`: two POSTs on the same host.
   - `postnl.post/api/v1/auth/token` returns a visitor token that lasts a day
     (`expires_in`). An empty or implausibly long token is refused.
   - `postnl.post/api/v1/tracking-items` takes the barcode with that token. The answer echoes
     a batch; only the item whose `item` equals the requested number is read.
   - Each call replays once after a transport failure or HTTP 502/503/504. The token call
     replays after a 429 only when it carries a valid `Retry-After` that ends before the
     lookup does. The tracking call replays a 429 every 2 s, and 250 ms after each wait PostNL
     named (`Retry-After`, or else `x-rate-limit-reset`) ends, while a try still fits 1.5 s
     before the lookup's deadline. A replay that fails or does not answer by then leaves the
     429 standing. Both calls share a cancellable deadline; other errors are not retried. A
     429 left standing is a rate limit whose message names the call, how many tries it made
     over how long and the wait PostNL asked for, or that it named none, so a host's log shows
     how often replays meet it. A lookup cancelled during a pause ends as cancelled.
   - Lookups that send through one transport take turns at the tracking endpoint, one call and
     its replays at a time, so two lookups do not replay into the same full minute. After a
     call refused on five tries or more, no call goes out until the soonest `Retry-After`
     they named that has not passed (at least 2 s, at most a minute, 30 s when none named one). A
     lookup that cannot wait for its turn or that rest and keep 3 s for its own calls fails at
     once as a rate limit with the reason `self_paced` and the wait, without a request. A
     restart forgets the turns and the rest.
   - Unknown barcode: an ordinary item with no events and "barcode was not found" in
     `message`. "Barcode was incorrect" means the same only for a 15-character `3S` barcode
     with a four-letter customer code, the layout the endpoint reads, where it marks a code
     PostNL did not issue, such as DHL eCommerce's. Those phrases are the only part of
     `message` read; the rest is provider prose that must not reach an error or log.
   - An empty history without that message is a `NoHistoryError`, inconclusive: PostNL lists
     mail from abroad it does not hold yet the same way. Duplicate matching identities are
     refused. HTTP 404/410 means the endpoint is unavailable, not the parcel missing.
   - "Barcode was not found" for a `3S` barcode the domestic tracker takes, "barcode was incorrect"
     for one the endpoint does not read (see Limitations), or "not found" for PostNL's own
     S10 number (ending `NL`, its check digit valid), asks for the delivery postcode: PostNL's
     international tracker holds neither parcels sent within the Netherlands nor items posted at
     PostNL's counters for abroad. With a postcode it takes, the domestic tracker has already been asked, so
     the lookup stays inconclusive; a postcode that is not Dutch and comes without its country,
     or cannot be of that country, is reported as not matching.

## Notes

- Token and lookup are one step: same host, same failure modes, so a second tier would add
  telemetry without a recovery path.
- One token serves the adapter's lookups until five minutes before it expires. The token
  endpoint's quota of 20 a minute is shared beyond one client and answers HTTP 429 past
  it, so a token per lookup failed at a low request rate. A kept token PostNL refuses
  (HTTP 401) is replaced once; a reply without a lifetime serves one lookup.
- `datetime_local` is the scan's local time even though PostNL appends `Z`. Each scan is
  re-read in the zone of its own `country_code`. Countries spanning several zones (US, CA,
  BR…), Spain and Portugal's mainland/island clocks and ambiguous daylight-saving clocks
  retain `local_time`. Invalid date text and unexpected nonzero offsets remain separate. The
  host archives these rows and asks providers for dated progress when the current clock
  cannot be resolved.
- Scans without a country are PostNL's own records (pre-advice, the shipper's data) and are
  read on Amsterdam time. Only that reading keeps them in PostNL's newest-first order among
  the customs stamps of a delivered parcel, and Swiss Post's copy of a pre-advice shows the
  same clock as `+02:00`. The label's creation and the processing record without a country
  are read as UTC instead: shippers' own copies of the label stamp show UTC, and only that
  reading fits the processing record between its dated neighbours. Each reading stays a
  guess: it is dropped when it breaks the order of the dated scans around it or lands after
  the lookup.
- The domestic tracker labels its observations with Amsterdam's offset, which two kinds do not
  keep. The export record (X01) is written in UTC digits: the destination posts state the
  export at those digits in UTC, an hour after the label, as Postal Ninja gives it. The
  destination's own scans, from the arrival there to the delivery, are written on its wall
  clock: the international tracker dates the same delivery at the same digits on the
  destination's zone. They are read on that zone when the country keeps one, and Russia's on
  Moscow's: mail from the Netherlands enters Russia through the Moscow exchange offices, and
  those parcels' records then fall before the reply. A destination with several zones,
  Portugal included, gives the wall clock alone, and Spain keeps the label, which is its
  mainland's clock. The crossing of the border is PostNL's scan and keeps the label.
- La Poste writes its scans in Réunion on Paris's clock, to the minute of its own tracker, so they are dated so and
  shown at the island's hour. The consignment's arrival (135) is the island's own.
- The post abroad can send a parcel's entry into customs and its release in one second, which either tracker lists in
  any order. The release is read as the later one: otherwise the parcel stays in customs until its next scan.
- Stamps with seven fraction digits (customs, bagging) carry a real `Z`: read as local
  times, they would break the list's order. Two customs stamps dated since August 2026 are
  the exception, the pre-declaration's receipt (6010) and the duties' confirmation (6061):
  their digits are Amsterdam's. The confirmation comes with the clearance, and read as UTC it
  came two hours after it in summer and one in winter, in replies given before that instant.
- The domestic tracker's labels carry no category. The shared wording rules stage them,
  except three they read as in transit: PostNL's announcement, its receipt and the driver's
  round.
- Categories supply the status. Exact English labels refine the categories that cover
  several milestones: sorting and the delivery round within `Processing`, PostNL's own
  acceptance and the customs pre-declaration, the item's data filed before PostNL has it,
  within `Transit`, customs release within `Customs`, and a return, under way
  or completed, within `Undelivered` ("will be returned" can still end in a new delivery attempt).
  PostNL's acceptance statuses 173 and 3116 read as acceptance whatever their wording, since a
  universal provider rewords 3116 ("Arrive at transit country or district"). `Preparing` is the
  item before PostNL has it, except status 3179 ("Item is being processed"): the sorting centre's
  step after the acceptance, just before the item is bagged, so it reads as in transit. Spring's
  hub abroad gives it too, before the item is ready to leave, and so does status 2024 ("The item is
  ready for transport to the last mile carrier"), which follows it there. A universal provider's
  copy of a scan carries its status number without the order, so the number alone decides.
  An acceptance dated after a scan that moved the item, such as PostNL's acceptance centre
  taking in an item flown in from abroad and collected at the airport, hands it on to the last
  mile and reads as in transit, not as a step back. So does a `Pre-advised` or `Preparing`
  status, such as the item ready for shipment, dated after the hub
  processed the item.
  Unknown categories leave the event unstaged and the shipment status unknown.
- Each scan keeps its numeric `status`, a slash and its category, trimmed and in lower case, as
  its `provider_code` (`37/delivered`); a scan without a category keeps its number alone. The
  parcel app's review asks the same map (`statusMap`) by that code, so it stages a scan by its
  category, label and number as the adapter does. A domestic observation, or a scan stored with its
  number alone, is read by the domestic labels. Adding the category changes no stored scan's
  identity, which the app keys on its time, place and wording.
- `unsuccesfull` is PostNL's own spelling. The corrected spelling is mapped too, so an
  upstream fix loses nothing.
- The item's `destination_code` becomes `destination_country`. The host uses it as a hint to
  propose one national-post confirmation for S10 numbers (see
  [routing](https://github.com/plhery/delivery-tracker/blob/main/docs/ROUTING.md)).
- The international tracker's reply names no sender, recipient or address. Only the fields above
  are read; the fixture carries a signature link so the test can assert that it stays out.
- PostNL's `3S` barcodes nearly all carry a four-letter customer code, which selects PostNL.
  Seven, eight or nine digits follow it. PostNL's barcode documentation gives a `3S` barcode
  thirteen or fifteen characters, but its tracking links also carry fourteen-character ones,
  bol.com's `3SBOLD` series among them.
  DHL Parcel prints `3S` barcodes as well, mostly with three letters, so those go to
  [DHL eCommerce Netherlands](../dhl-ecommerce-nl/README.md); a few barcodes of each carrier
  land with the other. Shorter codes, such as the two-letter ones PostNL's barcode
  documentation shows, stay suggestions. Recognition never asks PostNL about them: its
  endpoint calls them incorrect (see Limitations).
- The international tracker also holds parcels for Italy under `181` and fifteen digits, a
  series no public source shows; the corpus holds made-up numbers in that shape. Its serial
  counts up, and parcels under both `1810` and `1811` have been answered, so the rule takes
  any fourth digit. The barcodes of [BRT](../brt/README.md)'s parcel labels can open the same
  way, so `spring-gds-1810` only suggests PostNL, first, as the parcel's origin: where both know a
  number, the parcel is PostNL's. Recognition asks PostNL about that series alone.
  Other eighteen-digit numbers stay unasked.
- Parcels for Spain that InPost Spain delivers are also held under `78` and twenty digits,
  another series no public source shows; InPost Spain's page answers them as well. Austrian
  Post, USPS and Estafeta take twenty-two digits too, so `spring-gds-78` only suggests PostNL;
  recognition asks PostNL about that series and Austrian Post about any twenty-two digits.
  The international tracker holds such a parcel only when it crosses PostNL's network. One that
  Spring's own hub hands to Sending is on Spring's portal alone, so "barcode was not found" for
  this series stays inconclusive (`tracker_not_listed`).
- The first twelve digits of such a barcode are Sending's number for the parcel, and Sending's
  tracker answers them, not the whole barcode. Every answer about one, a miss included, names
  Sending and that number, so the lookup goes on there. Recognition does not count that as a sign
  that the parcel exists.
- For a parcel Sending delivers in mainland Spain, Spring's portal shows Sending's own twelve-digit
  number from `78` beside the barcode. The endpoint lists that number without scans, so the
  answer names Sending as the delivery carrier, and Sending's tracker supplies the history.
- `mailingtechnology.com/tracking?tn=` (Spring GDS) and retired `postnl.post/details/{n}`
  links are recognized when pasted. New links use `/track?barcodes=`.
- Not used: the Spring GDS portal (`mailingtechnology.com/tracking/?tn=`). It shows extra
  internal legs for the same barcode, the delivering carrier and that carrier's own number, and
  the parcels for Spain the international tracker does not list. Its CDN refuses plain HTTP
  clients with HTTP 403 and serves the page to a browser.

## Limitations

- The international tracker has no delivery estimate. Only the domestic tracker, which needs
  the postcode, has one.
- Until a parcel from abroad reaches PostNL's network, the international tracker lists only its
  pre-advice: the label's creation and the announcement to PostNL. The sender's own logistics
  at origin, such as a Chinese warehouse's sorting, export clearance and departure, are not in
  it; universal providers can relay them.
- The endpoint answers "The shipment barcode was incorrect." for 13- and 14-character `3S`
  barcodes, which are PostNL's (Parcel EU among them), and for 15-character ones without a
  four-letter customer code. That says nothing about the parcel, so the lookup asks for the
  postcode when the domestic tracker takes the barcode, and stays inconclusive otherwise.
- The tracking endpoint admits 20 calls a minute on each of several backends, shared with
  every visitor of the site, so a lookup meets HTTP 429 whatever its own rate. Each backend
  keeps its own minute: the `Retry-After` of calls a few seconds apart jumps by tens of
  seconds, and a call refused with a long wait can go through two seconds later. A try goes
  through only now and then, so the tracking call keeps trying every 2 s for as long as the
  lookup lasts. A lookup whose every try meets a full backend fails as a rate limit, and the
  lookups after it rest (see `direct`). A lookup holds its turn while it replays, so another
  one through the same transport waits that long.
- A `3S` parcel sent within the Netherlands is only on PostNL's domestic tracker, which shows
  it only with its delivery postcode. So is an item posted at PostNL's counters for abroad,
  under PostNL's own S10 number: universal providers relay its receipt, its departure and its
  crossing of the border while the international tracker does not know the number. Without a
  postcode, the lookup asks for it and other sources are asked. The domestic tracker also shows parcels PostNL delivers abroad, under the
  destination country and postcode. A postcode is read as Dutch unless its country comes with
  it or its layout is Portugal's, so a parcel bound abroad is looked up there only when the consumer knows the
  postcode's country.
- A postal item from abroad that PostNL delivers, such as Royal Mail's, is on the domestic
  tracker under its S10 number, with customs and the delivery in the Netherlands. The
  international tracker calls such a number incorrect, so it is not asked about one: its
  quota is shared with every visitor. Without a postcode the adapter sends no request, asks
  for none and answers inconclusively (`tracker_not_listed`): it is asked about the item as a
  delivery partner, and the consumer gives the postcode it has. A hand-over to PostNL is
  proposed for these items although the postcode is optional, as PostNL is the country's post.
- The endpoints are undocumented and can change without notice.

## Testing

`npm run test:carriers:live -- carriers/spring-gds`. It checks that a never-issued S10
number returns a clean 404. With `SPRING_GDS_TRACKING_NUMBER` set to a live parcel, as a
consumer stored it, it also checks that `trackCarrier` returns that parcel's history; for a
`3S` parcel sent within the Netherlands, set `SPRING_GDS_POSTCODE` to its delivery postcode.
