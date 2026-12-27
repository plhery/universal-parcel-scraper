# InPost

The Polish locker and courier network and its cross-border hubs (last mile in PL, IT, PT and
GB). Tracked through the keyless `inposteasy.com` hub API; no postcode or link needed.

## How it works

1. `direct`: one `GET https://inposteasy.com/api/tracking/{trackingNumber}?language=en` (without `language` for a Polish reader). No cookies,
   account or browser state. A hub-confirmed collection can also query ShipX
   for its pickup point within the remaining budget, and InPost's public list of points
   for the hours of one that closes, while the parcel waits there.
   - The echoed `trackingNumber` must match the request, otherwise `SchemaError`.
   - HTTP 404 is not-found only when the structured `NOT_FOUND` problem identifies the
     requested shipment, directly or inside the tracking-error wrapper. An unrecognized
     404 stays inconclusive. Long-expired numbers also return not-found.
   - Transient HTTP failures get one retry within the lookup budget. Other failures keep
     their HTTP status, retry window and bounded diagnostics.
2. `shipx`: a parcel-specific hub tracking error with HTTP 500 can query the keyless Polish
   ShipX route for a 24-digit number. The whole identifier, an InPost courier or locker
   service, and a current status matching the newest explicitly dated scan are required.
   It returns a status-only answer, marked `summary_only`, so a fuller provider history
   remains eligible. Unknown statuses and ShipX absence leave the hub failure inconclusive;
   generic outages, rate limits and definite hub negatives never start this step. Recognition
   takes it too: a hub failing on one parcel says nothing about the number, and InPost's own
   feed can confirm it.
3. `trawl`: a number in Yodel's layouts that the hub knows by its creation alone, or doesn't know,
   is asked of InPost UK's own tracker through the browser service. Its result page runs a
   Cloudflare Turnstile check and posts the number with the widget's token to
   `POST https://inpost.co.uk/tracking/api`. The [InPost UK helper](../../trawl/inpost-uk-browser.mjs)
   lets the page do both and returns the one reply bound to the whole number.
   - Its scans carry the hub's codes, so the same map stages them. Its own notice that the parcel is on its way to
     InPost (`INF.1006`), before or after the creation, is registered: InPost does not have the parcel yet.
   - The tracker's answer replaces the hub's when it holds more than the creation. When its scans
     stop short of InPost having the parcel, such as its notices that the parcel is on its way to
     InPost, they are shown and the answer stays open to a provider's fuller history. A tracker
     that can't be read, or adds no scan, leaves the hub's partial answer as it was, still open to a
     provider. For a number the hub doesn't know, both must say not-found for the lookup to say so: a
     tracker that can't be read fails the lookup with its own error.
   - The hub's creation-only answer hands the parcel to this step with reason `other_country`, as
     DPD Germany's does for a parcel its group holds abroad: the hub answered, so a consumer's
     health need not count the hand-off as the hub failing.
   - Recognition and lookups without the browser service skip this step.

## Notes

- The parcel-level `status` code sets the overall stage and each event's own code sets that
  event's stage; the two are independent in the payload.
- A drop-off at a locker or a courier collection reads as accepted, a parcel handed to the
  courier for delivery as out for delivery, and a refusal as a failed attempt. A pickup deadline
  that passed (LMD.9002) is an exception, not an attempt; the return follows as LMD.9014. The centres
  the parcel passes after that, or after RTS.1001, are its way back to the sender: an exception. A round or a
  wait before RTS.1001, or a delivery (EOL.1001) at any time, gives it to its recipient after all. The
  drop-off's code (FMD.1001) can be titled "We will collect it soon": the sentence under it says the sender has
  dropped the parcel off, so it is accepted too. A sender delivering to a logistics centre
  itself has no posting or collection scan: the centre's receipt right after the parcel's creation
  is then the acceptance.
- A parcel stored in a nearby locker while its own is full is ready for pickup there, since
  the same code opens it. When that storage expires it is in transit again, on its way to
  the chosen locker.
- A reminder of a parcel in a locker (LMD.9001) gives its last moment there. By InPost Poland's
  [terms](https://inpost.pl/sites/default/files/docs/regulaminy/regulamin-uslugi-inpost-paczkomatr-247-obowiazujacy-od-10112026-2402308.pdf)
  it leaves 12 hours, or 24 where it comes two days after the parcel, at a locker with opening hours. The United Kingdom's lockers
  keep a parcel [three days](https://inpost.co.uk/blog/collect-in-3-days) and remind after two. Before the
  reminder the reply says nothing of the end: a parcel in a Polish locker gets the 48 hours of those terms, and
  one at a shop or in another country no end.
- InPost [publishes its event codes](https://developers.inpost-group.com/tracking-events), and the map
  takes the ones no public parcel has shown from there. The hub's wording can say less than the code:
  "Delivery issue, contact us" is a parcel definitively missing (EOL.9001) or damaged (EOL.9002), an
  exception and no attempt.
  "Handover Delivered" (EOL.1009) is a parcel passed to a merchant or a new carrier, which InPost says it does
  not mark as delivered.
- "Failed delivery attempt" and "Delivery rejected" do not say why. The sentence under them does, that the
  courier did not meet the recipient or that the recipient refused the parcel, and it joins the title. The scans
  [Mondial Relay](../mondial-relay/README.md) takes from the hub keep the title alone: they carry no code and
  are matched by their wording.
- An unmapped code gets no stage: the phase prefix does not decide it. The result is
  `unknown` with the raw wording kept, and the sync records it for review.
- Scans keep their wording and their code (`provider_code`). The parcel app's review asks the
  same map (`statusMap`) by the code, and a copy without one by its wording, through the code
  `statuses.json` records it with; a redirect or a delay notice stays without a stage there,
  since it takes the stage before it. On a later day than a round, such a notice says the round ended without
  a delivery, and the parcel is in transit again. Adding the code changes no stored scan's identity, which
  the app keys on its time, place and wording.
- Forwarders on the line into Poland copy ShipX's statuses in English, title then sentence. `relayed.ts` reads
  them for the forwarders' maps, by the sentence: one title, "In delivery.", heads a round and a round that found nobody.
- Timestamps are kept exactly as sent with their offset. An offset-less value is dropped,
  not stamped with `Europe/Warsaw`, because four countries share this endpoint.
- The hub also knows Mondial Relay's parcels by their label's first twelve digits, and
  delivers some of them, such as those for Italy. [Mondial Relay](../mondial-relay/README.md)
  asks it for that last mile through `parseInpostHubReply`; this adapter does not take those
  numbers.
- The hub words every parcel's scans in Polish, whatever its country or the
  `Accept-Language` header, unless `language` is set. A lookup whose `language` is Polish
  gets that; any other asks for English. Codes, clocks and places are the same in every
  language. A scan stored in one language takes the other's wording in place: at its
  instant, the same stage and place identify it.
- An empty `statusTitle` falls back to the raw code so a sparse event still reads as
  something.
- At most 20 events are returned, newest first.
- `JJD`/`JD` + 16 digits and bare 24-digit numbers are low confidence: `JJD` collides with
  DHL and needs a domain hint or an explicit pick. `JJD` and sixteen digits is the plate
  Yodel, InPost's UK network, prints, and no DHL sample has that length, so `inpost-2` puts
  InPost first for it, with DHL beside it, and [AliExpress](../aliexpress/README.md) for `JJD00022`, the
  plates seen in use: Cainiao's tracker follows AliExpress's parcels to the United Kingdom under them from China on.
- bpost, Ciblex, Austrian Post, Express One and Iran Post print 24 digits too. Express One's
  can open with 60, as InPost's do, and Iran Post's leading digits vary, so a bare 24-digit
  number stays low confidence. Detection lists InPost first, ahead of the country hint, for the
  leading digits its tracker has answered, and keeps the others as candidates.
- Yodel, InPost's UK network, also prints two digits, three letters, seven digits, `A` and
  three digits. Nothing in that layout names InPost, and ArrowXL's references share it, so it
  is low confidence too.
- Links carry the number. The Polish page does not find Yodel's layouts, so those open
  InPost UK's page, where Yodel's former tracker now forwards them.
- For days the hub can know a parcel in Yodel's layouts only by its creation, while InPost UK's
  own tracker, which the providers relay, has it on its way and received. Such an answer is
  marked `history_truncated`, so a fuller provider history naming InPost replaces it instead of
  sending the parcel back to registered. The hub's first warehouse scan ends this. The `trawl` step
  asks InPost UK's tracker for such a parcel when the browser service is configured.
- InPost UK's tracker can also hold such a parcel only by its creation and a change of collection
  point while the providers relay its whole journey under Yodel's name, as sentences without codes.
  The carrier-scoped wording rules (`core/status/scoped.ts`) read the ones the shared rules miss or
  misread: the national hub, the driver's round, and "Your parcel has been collected", which is the
  recipient emptying the locker.
- Each event keeps its place, a town or hub with its country. A delivered parcel keeps
  its delivery time, and the destination country is kept; the origin country is not.
- The hub's recipient name and address are read, and on a delivered parcel the name given as its
  signature is the signatory. The recipient's phone is not kept.
- The separate keyless ShipX route is `GET https://api-shipx-pl.easypack24.net/v1/tracking/{number}`.
  Its [official schema](https://dokumentacja-inpost.atlassian.net/wiki/spaces/PL/pages/11731050)
  includes locker names and addresses in `custom_attributes.target_machine_detail`.
  `expected_flow` contains forecast stages, not completed scans or a delivery estimate.
  Its point is added only for the same whole identifier, with matching collection
  progress and a scan clock no older than the hub's, to the second: ShipX leaves out the
  milliseconds. It must identify a locker or
  public pickup service. Delivered parcels require actual collection evidence;
  planned destinations, door deliveries and returns have no point. A reminder of a waiting parcel
  (`pickup_reminder_sent`) is still the wait. The locker's position goes on the scans of that wait and
  on the collection, whose place names the town alone. ShipX history
  never replaces hub history: its wording, places and clocks can differ and create
  duplicate scans. The status-only fallback uses the actual scan clock, never
  `updated_at` or the forecast. A delivery reminder at an address means an unsuccessful
  delivery attempt, not a parcel ready for collection. Its
  [status vocabulary](https://dokumentacja-inpost.atlassian.net/wiki/spaces/PL/pages/18153478/Statuses)
  defines these distinctions. ShipX failure leaves a healthy hub history usable.
  Recognition reads no pickup point; it asks ShipX only after the hub fails on the parcel.
- ShipX's reply says of a locker that never closes that it is open "24/7". For any other point the hours come from
  the public list behind InPost's map, by the point's name: `GET https://api-pl-points.easypack24.net/v1/points/{name}`
  in Poland, `api-it-points` in Italy. It gives each day's in minutes after midnight, and the same in words. At one
  Italian shop in four the words give other times than the days do, and some hours are for the summer alone: such a point
  shows none.
- Yodel's former site, now `manage.inpost.co.uk`, still answers its GraphQL API (`POST /graphql`)
  without a session or token. `trackParcel(consignmentOrUpiCode, postcode)` returns Yodel's own scans
  under Yodel's own codes, but only with the delivery postcode: without one it answers `Tracking error`
  with code 2, with a wrong one code 1, and for a number it doesn't know code 3. The
  [Home Assistant Yodel integration](https://github.com/jampez77/Yodel) sends the same query. Its
  `customerTrackingParcelsResponse` field also holds the recipient's address and e-mail. This adapter
  takes no postcode for InPost, so it leaves the scans.
- Without a postcode, `parcel(upiCode)` there gives the day the parcel should arrive by, which neither the
  hub nor InPost UK's tracker states. The adapter asks it for a number in Yodel's layouts that is still on
  its way, for the echoed number and the day only ([expected.ts](expected.ts)). The number comes back with
  one J less, and empty fields for a number it doesn't know. An answer without a day, or none, leaves the
  hub's result as it is. CloudFront refuses curl's own User-Agent and takes the adapter's.
- InPost UK's app API (`api-inmobile-uk.easypack24.net`) refuses every request without a signed-in
  token, and the Italian and Polish sites' tracking proxies take digits only.
- InPost Italy's page reads its own keyless ShipX, `GET https://api-shipx-it.easypack24.net/v1/tracking/{number}`,
  through its `/shipx-proxy/`. The Polish one does not know a parcel for Italy, so the pickup point of such a
  parcel comes from this one, under the same conditions. It can hold a newer scan than the hub. Its scans have no
  place and whole seconds, while the hub's carry milliseconds, so the app would store such a scan twice once the
  hub copies it: the adapter does not read them.

## Limitations

- A delivery estimate for numbers in Yodel's layouts alone. Pickup details depend on ShipX coverage and current
  collection evidence; the hub's place alone names only the town.
- No pickup point, and so no hours, for a parcel in a United Kingdom locker: ShipX does not know Yodel's layouts, the hub and InPost
  UK's tracker give the town and the kind of point alone, and the postcode-less summary says only that the parcel is there.

## Testing

`npm run test:carriers:live -- carriers/inpost`. The wrong-number check
needs no env vars; set `INPOST_DELIVERED_TRACKING_NUMBER` to also check a real delivered
parcel.
Set `INPOST_PICKUP_TRACKING_NUMBER` to also check a parcel ready for collection
or collected at a point.
