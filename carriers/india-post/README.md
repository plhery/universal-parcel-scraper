# India Post

India Post (Department of Posts, including Speed Post) S10 items ending in `IN`, tracked through
[MySpeedPost](https://myspeedpost.com/track), a third-party tracker that answers without an account.
India Post's own site is interactive, rate-limited and does not answer anonymous programmatic
requests reliably.

## How it works

1. `direct`: one stateful Livewire conversation with MySpeedPost. A per-lookup cookie jar
   (`fetch-cookie` + `tough-cookie`) carries the page's session cookie to every call and keeps
   concurrent lookups from sharing a component snapshot.
   1. `GET /track?n={number}&sync=true`; read the `track-consignment` component's `wire:snapshot` and
      the CSRF token.
   2. If the component is already `Completed`, its `tracking-request` attribute holds MySpeedPost's
      cached history. If `synced_at` is under 30 minutes old, or the page carries a Turnstile
      widget, return it. Otherwise dispatch `refresh_consignment` (the page's Refresh button) and
      poll; if the refresh fails, return the cached history.
   3. Otherwise `POST /livewire/update`: `__dispatch(set_consignment_number)` + `submit` for a `New`
      component, `fetchStatus` for one already `Processing`.
   4. Poll `fetchStatus` (up to 10 × 750 ms) until `Completed`, then parse the returned HTML fragment.
   5. When an update's script effect opens `https://track91.com/india-post/track?n={number}` for the
      same number, MySpeedPost has handed the lookup to track91, its operator's tracker. Load that
      page, call `submitTrackRequest` on its `tracking.tracker` component, then `pollWorkerStatus`
      (up to 10 × 2.5 s; the page polls every 5 s) until it holds a `result`. Its events are
      MySpeedPost's rows rendered in the zone asked: each time goes back under UTC, the label
      MySpeedPost gives, and the rows are read as on MySpeedPost's page. A failed check whose
      worker reports `not_found` ("Consignment Not Found") is not found; any other error, or a
      worker that stops without a result, is `IndeterminateError`.

Outcomes:

- `consignment_not_found` dispatch, or track91's `not_found` check: not found.
- Cloudflare interstitial (HTTP 401/403/419/429, `cf-mitigated: challenge`, or `Just a moment`,
  `cf-chl-`, `_cf_chl_opt` in the body): `IndiaPostChallengeError`, retryable, never not-found.
- Still `Processing` after the poll budget: `IndeterminateError`. The backend answered but proved
  nothing, so no not-found cooldown.
- A `log_event` dispatch named `tracking_rate_limited`: `RateLimitedError`. The component stays
  `New`, and from then on the form carries a Turnstile widget.
- A `New` page with a Turnstile widget, or a `turnstile-reset` dispatch: `IndiaPostChallengeError`.
  No token is sent, so the lookup stops before submitting.
- Any other component state: the completed history the HTML still carries, else
  `IndeterminateError` naming the state.

## Notes

- Stale caches are refreshed because MySpeedPost serves its last sync until someone presses Refresh;
  `sync=true` does not renew it. A cached "Item Booked" can hide days of later scans.
- MySpeedPost rate-limits after a handful of fresh lookups in a row.
- Cloudflare's passive loader `/cdn-cgi/challenge-platform/scripts/jsd/main.js` appears on ordinary
  200 pages. Treating `challenge-platform` as a challenge marker once made every lookup fail.
- Identity is bound twice: the snapshot's `consignment_number` and the fragment's
  `#consignment_search` value must both match.
- `event` is either prose (older syncs) or a bare code (`ITEM_BOOK`, `BAG_DISPATCH`,
  `CUSTOM_RECEIVE`…). Known codes are spelled out, with `ITEM_BOOK` → "Item Booked" to match the old
  prose so stored rows don't duplicate. Other codes become title case.
- Most rows have no stable status code. `event_type`, `event` and `remarks` are joined into one normalized
  key and matched by substring, most specific first; "lost" must be a whole word. Unrecognized rows keep
  an `in_transit` stage with an `unknown` status, so no scan is dropped and no terminal stage is invented.
  Only "Unknown Event" without a remark, which names no step, is left out.
  The parcel app's review (`statusMap`) reads a stored scan's code and wording the same way. It
  leaves an unrecognized row open, so the review shows wording no rule knows.
- A remark that says more than the event, such as who took the item or why it was not delivered,
  follows the wording in brackets: "Item Delivered (Received by Example)". Whoever that names, or an
  "Article Delivered to Example", is also `signed_by`; a letter typed to fill the field is nobody. A remark
  that repeats the event, or gives a flight, does not follow it.
- The office that booked an item can file its bagging after another office delivered it, for several items in
  one second. The item stays delivered.
- `ItemReturned` "Item Returned to Sender" is the destination office sending the item back. Its
  later rows, the round to the sender included, are the return under way (an exception) until
  "Item Delivered (Returned to Sender)", which is returned. An office that takes the item out again gives it
  to its recipient after all. Worded "Item Return" alone, it can also be the postman bringing the item back
  for another round, there or at a branch office, so it starts the way back only once a later row is at the
  booking office, in its sorting district (the PIN's first three digits), or at an office of another district
  the item passed before.
- `CUSTOM_RECEIVE` is customs. `CUSTOM_RETURN`, "Out of Export Customs" and "released by export Customs" mean customs handed
  the item back: in transit, not returned to sender. "Sent to Export Customs" is the export clearance on the way
  abroad, in transit too.
- `tracked_at` without an offset is read as `Asia/Kolkata`. `synced_at` is returned as
  `source_synced_at`.
- The Consignment Details card's Article Type ("Inland Speed Post", "Foreign Speed Post
  Merchandise") becomes `service_name`.
- The page's Destination card names the destination country. It becomes `destination_country`
  (or `destination_country_name` when the name has no ISO code), so the host can confirm the S10
  number with that country's post. The card also gives `receiver_address`: the district and state at
  home, whose office is the post office that delivers, and abroad the office, which is the recipient's
  own town. track91 gives the destination's PIN alone.
- Rows the destination's post scans carry its office's wall clock, labelled as India's: La Poste's
  scans read 3.5 h early in summer. They run from the first row marked `(Inb)`, or the first flight
  arrival whose route lands in the destination country, to an outbound mark, a transfer to the
  office of exchange or an arrival elsewhere. Replies for the same item alternate between prose with
  `(Inb)` marks and bare codes without them, so both signals are needed. These rows are read in the
  destination's zone; for a country with several zones or none known they keep the wall time in
  `local_time` with no offset. Flight rows keep their own reading.
- Without a Destination card, the relayed flights stand in for it: the country the last flight lands
  in, once a flight has left India, unless that is India (a domestic flight or a way back). A take-off
  names only its next airport, which can be a hub, so only the last flight counts. With no arrival
  there relayed, the rows start once that flight has taken off, timed on its airport's clock: scans
  before the final leg, in India or at a hub, keep India's label. A hub may still be on the way, so
  the country is not reported and these rows keep their wall time in `local_time`.
- track91 gives no Destination card, article type or office PIN. Each ground scan uses the country of its preceding flight
  arrival (an airport or a UN/LOCODE such as `AUSYD`), until the next arrival changes it. A take-off names only its next
  airport, often a hub on the way, so it sets no zone. Without an arrival, the rows marked `(Inb)`
  and those after the last flight's take-off, found as without a Destination card, keep their wall
  time in `local_time`; that take-off also ends an earlier arrival's country. Its replies alternate between
  codes and prose; a prose take-off reads "Aircraft Departure" and is typed as a take-off, and a
  prose "Bag unloaded at destination Airport" counts as an arrival, as its code does. A prose landing
  ("Aircraft arrival in Transit country") and hand-over ("Handed over to Airport facility by Airlines") are read
  on their airport's clock like MySpeedPost's, and keep the wording as their code, by which a stored row is found. The
  destination post's delivery reads "Delivered" alone, matched as the whole wording so a failure
  worded around it still reads first.
- A take-off row (`event_type` `AircraftTakeOff`, whose office starts with the airport's code as in
  `Office - DEL 00000000`) carries the departure airport's wall clock labelled `Z`: a take-off was
  seen recorded hours before its labelled time. Its digits are read in the airport's zone, from the
  shared airport lookup. The row is found by its code because its wording changes.
  A take-off at an airport the lookup does not know keeps its label, and one whose label is not UTC is
  read like any other row. The mail's hand-over to the airport (`HandedOverToAirportFacility`)
  comes the same way, to the minute: labelled as UTC, a hand-over at Delhi's office of exchange
  followed its flight's take-off there. It is read on its airport's clock when the office names
  one, on the clock of an office of exchange abroad its UPU code names (`Office - CHZRH`, Zurich,
  whose hand-overs carry the clock of the take-offs there), else on India's; an office abroad whose
  clock is unknown keeps its label. The airline reports the bag's unloading ("Bag unloaded at destination
  Airport") and receipt ("RECEIVED") with it, labelled at most a minute apart, at its office or an
  airport on its clock. They take its clock, also once a flight's arrival in the destination
  country has opened the destination's rows: read as UTC, an unloading came after its flight left
  Delhi and before it could land. A bag's arrival labelled UTC more than five minutes after
  MySpeedPost's own sync of the reply (`synced_at`) is no UTC instant either: one came labelled hours
  past it, the wall clock of an airport ahead of UTC that the row does not name, so its digits stay
  its wall time in `local_time`. The destination's hand-over, after the last flight's arrival, is
  filed under the first flight's office of exchange and route: on the clock of the airport the last
  flight landed at, where it follows that landing (on India's clock, an Auckland hand-over came
  after Auckland's office of exchange received the bag). After a direct flight, that landing is its own
  flight's, which counts once India's clock would put the hand-over after the take-off: a New York hand-over
  came in mid-flight. It then has no place: the office it names is India's. One that names no office and follows no
  landing keeps its label. Replies that give India Post's own codes write the hand-over
  as a receipt (`ItemReceived`, "RECEIVED") whose flight remark leaves from the office, and the
  landing as `TransportLegCompleted`: they are read the same way. The mail's loading for a flight
  (`Loaded`, at the take-off's office with that flight's remark) is on the airport's clock too: read
  as UTC, a bag was loaded over an hour after its flight took off from that airport. A bag's unloading
  is on the clock of the airport its route ends at once a flight has left for that airport, though
  its office names the route's first: one reached MySpeedPost hours before its labelled
  time. A reply in bare codes gives that arrival as `MailArrived`, at the same digits and read the
  same way. The same row before that flight, the unloading at the route's first airport, keeps its
  label.
- The flight's landing (`AircraftArrived`, "Aircraft arrival in Transit country") keeps the
  take-off's office and its remark names the route. It carries the landing airport's wall clock
  labelled `Z`: read as UTC, a Zurich–Boston flight landed three hours after take-off. It is read
  on the clock of the airport the route lands at, from the same lookup, and keeps its label when
  the lookup does not know that airport or the route does not start at the office.
- Take-offs use one wording even when the source switches labels. A strictly formatted flight remark
  supplies its flight number and route. Known departure airports are
  named with their country so maps can locate the scan. A departure's route does not prove arrival.
- `MailArrived` with a matching flight remark places the arrival at that flight's destination;
  its office field still names the origin. The description keeps the arrival's own flight number
  and route, and the location excludes the origin's pincode and directory coordinates. Ordinary
  sorting arrivals without a matching flight remark keep their office.
- MySpeedPost can restate a scan at the same second and office in other words and under another
  `event_type` ("Item bagged" as "Bag Closed"), and a reply never holds two scans at one second
  and office. So the app identity policy updates the stored scan at the same instant and location,
  when the match is unique both ways, whatever the provider code. A stored location that kept
  "Office - " before a name or a UPU code, or kept a bare code, matches the location the adapter
  gives for it. A bag's arrival, coded `MailArrived` in one reply and worded "Bag unloaded at
  destination Airport" in another, is one scan even when only one of them is placed: the prose
  can lack the flight remark that places it. Its `relabelledFrom: 'Asia/Kolkata'` lets a scan abroad take over the row stored
  under India's label, which a reply in bare codes without the flights gives it, by wall clock,
  provider code and location. The replies code one scan abroad differently: "Send item to domestic
  location (Inb)" is `SendItemToDomestic` in prose, `ItemDispatched` in bare codes, and its wording or
  `ITEM_DISPATCH` on track91. The adapter gives it the bare reply's code in all of them. The consumer
  owns the stored rows and notification receipts.
- IDs and pincodes arrive as numbers or strings, hence `cleanScalar`. A pincode is kept in the
  location only when it is exactly six digits and does not start with 9: those belong to the Army
  Postal Service, which India Post also gives foreign mail, and place no office.
- "Office -" followed at most by a code (`Office - 00000000`, `Office - FRA`) stands for an office
  India Post does not name. The location leaves it out and keeps the pincode alone, unless the code
  names an airport abroad: the office of exchange there carries an Indian office's pincode. An
  office of exchange's UPU code (`Office - DEFRAA`, `Office - DEFRA`, or bare as `INMAAB`) opens
  with its country and is left out the same way, when the airport after the country keeps that
  country's clock, or when the code of a city of several airports and an office's letter follow
  (`RUMOWA` is Moscow's): a name of five or six letters ("KANPUR", "RODGAU") is kept. An office
  abroad India Post names after "Office - " keeps its name alone.
- A row's `pincode_info` is MySpeedPost's directory entry for the pincode, not for the office:
  "KOLKATA FOREIGN LCAO 900056" comes back as an office in Delhi, and unverified entries can be
  hundreds of kilometres off. Its coordinates become the scan's `point` only when the entry is
  verified and names the scan's own office. The rest of the entry is never kept.

## Limitations

- No ETA.
- Only booking, dispatch, customs, flight and delivery rows have been seen live. Failure, return and pickup rules
  come from prior art ([njs-tracker-scraper](https://github.com/bivu-m/njs-tracker-scraper)).
- A row's `pincode_info` holds a post office's contact number, which is not read.

## Testing

`npm run test:carriers:live -- carriers/india-post` with `INDIA_POST_TRACKING_NUMBER`
set to a real consignment. The synthetic not-found case runs without it.
