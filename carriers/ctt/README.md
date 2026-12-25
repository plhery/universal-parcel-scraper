# CTT Portugal

The Portuguese postal operator, for its S10 numbers ending in `PT` and for mail from abroad
under the S10 number its origin post gave it. Tracked through the OutSystems data actions on
`appserver.ctt.pt` that back the public tracker. CTT Express (`ctt-express`) is a separate
carrier.

## How it works

1. `direct`: the whole OutSystems ceremony runs inside one step.
   1. Derive the tokens: `GET /CustomerArea/moduleservices/moduleversioninfo` for
      `moduleVersion`, then the module manifest and the `PublicArea_Detail` screen bundle for
      each data action's `apiVersion`. CTT rotates both on every frontend deploy, so they
      are never pinned.
   2. `POST …/PublicArea_Detail/DataActionGetObjectEventsByInputObjectCode` without a cookie.
      It answers `403 Invalid Login` and sets the `nr2Users` session cookie on that same
      response: the 403 is the bootstrap. The retry sends the cookie plus `X-CSRFToken` read
      from its `crf=` field. Only one retry; a second failure is `CttApiError`.
   3. If the reply says `hasModuleVersionChanged` or `hasApiVersionChanged`, re-derive the
      tokens once and replay.
   4. `Found:false` means either an unknown number or a backend outage. Only then is
      `DataActionCheckIPLocked` called to tell them apart: `NotFoundError` for a genuine
      miss with an explicit healthy response, `CttMaintenanceError` (a `MaintenanceError`)
      for an announced outage. Missing or malformed flags stay inconclusive.
   - Every request sends a browser `User-Agent`; Cloudflare answers error 1010 without one.
   - Transient HTTP failures get one retry within the lookup budget, including during
     bootstrap. Persistent failures keep their HTTP status, retry window and bounded
     diagnostics; HTTP 503 remains maintenance.
2. `recheck`: CTT's lookup can answer `Found:false` for a shipment it holds and find it again a second
   or a few later. When the budget allows, a not-found is asked again after one second and after two
   more; only a shipment found replaces it.

## Notes

- `Found:false` is never treated as not-found directly: that would hide outages behind the
  not-found cooldown. The maintenance check runs only on a negative, since a found parcel
  already proves the backend is up.
- `CttApiError` is an `IndeterminateError`: a broken ceremony proves nothing about the
  shipment.
- Only the integer `StateId` is mapped, never the localized Portuguese `State` text. It is
  also returned as `provider_code`. An unmapped `StateId` gets no stage and the sync records
  the raw wording. The app's review asks the same map by that code (`statusMap`); wording
  without a code stays open there. State 3's "Importação cancelada." voids the arrival scan
  CTT recorded a second earlier at another office, so the map leaves it without a stage. So
  does state 4's "Os dados de envio foram alterados.", a change to the shipment's details such
  as its delivery moved to a locker.
- Mail from abroad that arrives (UPU `EMD`–`EMI`, `EDA`–`EDH`) at an office of exchange of the
  country it came from is a return back at its origin. From that arrival on the scans carry
  `provider_leg` `return`, and a movement or delivery among them is `returned`: CTT calls
  that country the destination, whatever `StateId` it gives.
- State 6 ("Em devolução") starts the way back to the sender. The scans after it are the return
  under way, the round to the sender included, until state 5 says the sender has the parcel. CTT
  can still hand over a parcel it was sending back: a scan of state 14 or 12 ends the way back.
- State 8 ("Em espera") is a hold. CTT records it as a parcel reaches a centre or waits for its round,
  where it is in transit. Right after a failed visit the parcel has not moved, so the hold keeps the
  failed attempt until a scan moves it on.
- A timestamp's `Z` is no offset: the digits are the wall clock where the scan happened
  (`clock.ts`). The tracker is an OutSystems app whose DateTime values travel as UTC strings,
  and its page shows the digits unconverted in any browser zone. UPU's tracking has the same
  wall clocks for CTT's posting and dispatch, and 17TRACK reads them on Lisbon's clock
  (checked 2026-10-10).
  - A scan at an office of exchange (`PTLISA - …`) or one of CTT's own sites (`Centro
    operacional` or `C.O.`, `Loja CTT`, `Ponto CTT`, `(CDP)`) is on Portugal's clock. That is the
    Azores' for a postcode from 9500 or a town only the islands have, and Lisbon's otherwise.
  - A scan at an office of exchange of the parcel's origin or destination country is on that
    country's clock, as a return arriving back at the origin's office.
  - On a parcel bound abroad (`RecipientCountryCode`), the destination post's events
    (UPU `EMD`–`EMI`, `EDA`–`EDH`) keep that post's wall clock: they are read in the
    destination's zone. When it has several they keep CTT's `Z`, the last guess: hours off,
    but the reply keeps its instants. CTT relays them unconverted: an Italian delivery
    comes at the Italian office's time.
  - A site where the destination post has a scan of its own is in that country: the site's
    other scans are on the same clock, whatever their event code.
  - A scan placed by a town and its country (`EXAMPLE - DE`), as an express network that
    carries the parcel abroad places them, is on that country's clock, whatever its event
    code: read otherwise, a town's departure would come before its last arrival there.
  - On mail from abroad, the origin post's events (UPU `EMA`–`EMC`, `EXA`–`EXD`) keep that
    post's wall clock: they are read in the zone of the sender's country, else of the country
    that issued the number, unless the location names a Portuguese office or CTT site. An
    origin with several zones keeps CTT's `Z`.
  - On a parcel CTT Express hands over in Spain, a scan at one of its agencies (a six-digit
    code starting `00`, as in `009999 - (PL) …`) is on Madrid's clock: CTT Express's own
    tracker dates that arrival two hours before the digits CTT shows. The kind `(PL)` marks
    CTT Express's centres even when their name starts `C.O.`, as CTT's own do. Under that kind,
    `CO` without stops before a Portuguese town is one of CTT's own centres, on Portugal's
    clock: CTT Express's own tracker dates the round and the delivery there at CTT's digits.
  - A scan placed by the bare name of a Spanish provincial capital, or of Alcantarilla, where
    CTT Express has a hub, such as the shipment record CTT Express sends, its hand-over or a
    delivery round in Spain, is on that town's clock: Madrid's, or the Canary Islands' for
    their two capitals. CTT Express's own tracker dates the record and its dispatch an hour
    before CTT's digits in winter, to the second. A parcel bound to another country, where a
    town of that name may lie, keeps that country's clock.
  - CTT Express's shipment record can also come with no place, or with a bare number for one.
    Nothing in the reply then tells it from CTT's own record of the information, so it stays
    on Portugal's clock.
  - The acceptance CTT records with no place up to a minute before a scan at an agency or
    such a town uses that site's clock.
  - Any other scan is CTT's, on Portugal's clock.
  - Ship24's and 17TRACK's copies keep CTT's digits, so a location they relay takes the same clock:
    a CTT Express agency's scan is Madrid's there too.
  - Any other offset is taken as sent. Wall times sort among instants by their digits.
- The app identity policy in [app.ts](app.ts) requires the same instant and `StateId` before
  updating a stored scan. Its `relabelledFrom: 'UTC'` lets a scan on its own clock take over
  the row stored under CTT's `Z`, by wall clock, provider code and location, and its
  `matchWallClock` lets a scan read on another zone take over the row showing its wall clock.
- Event `Local` mixes depot codes and point names. It is kept as a coarse location. The number and kind CTT writes before a site's name
  (`009999 - (PL) `, `9999999 - (CO) `) go, in providers' copies too, and so does the UPU code
  before an office of exchange's (`PTLISA - (OUTRO) `), which clocks read first. Bare
  numbers, such as the Spanish post office code on the acceptance CTT relays from Correos, are no
  place and are dropped. So is the place of the data record ("A informação sobre o envio foi
  recebida."): it is the office that filed it, CTT Express's customs hall in Madrid for a parcel
  still abroad, and only sets the record's clock.
- The recipient's name (`Recipient`) and address (`RecipientAddress`, else the town of
  `RecipientPostalCodeAndTown`) are read, and on a delivered parcel who received it
  (`ReceptorName`, on the delivery's scan; "RECETOR COM PIN", a delivery released with the PIN CTT sends, reads as the recipient). A Portuguese postcode and town after the
  address's last comma go on a line of their own. The sender's name (`Sender`) is read when the
  record gives it, the sender's e-mail is not.
  The recipient's country (`RecipientCountryCode`) is the destination, and sets the clocks above.
  From state 6 on the record gives the sender in those fields, so a parcel with that scan gets no
  recipient and no destination.
- A parcel waits at the place of the scan that makes it available ("disponível para
  levantamento", or its arrival in a locker), until that scan's `WithdrawalDate`, as the
  tracker shows it ("Local até 5 Janeiro"); `1900-01-01` is an empty date. The scan only names
  that place. For one of CTT's offices (`Loja CTT`) or partner shops (`Ponto CTT`), a second read
  asks the directory behind CTT's network locator (`POST https://locations.ctt.pt/points/search`)
  for its address ([points.ts](points.ts)). That directory searches addresses, towns and
  postcodes, not names, 100 points at most, so the postcode or the town in the scan's name finds
  the point, else the name itself or its longest word, in two requests at most. The address is
  given only when one point has the scan's name; otherwise, or if the read fails, the name stands
  alone. Payshops and lockers keep their name: their scans give neither postcode nor town, and
  several share a name. "Chegou ao ponto de
  entrega." at one of CTT's own centres is the parcel leaving for the shop, which receives it up
  to a day later: it is in transit.
- A scan's `Reason` and `Situation`, why a delivery failed, follow its wording as on the
  tracker's page. State 3, read by its wording, goes without. "O envio foi recolhido." under
  state 1 is CTT taking the parcel, `accepted`.
- At most 100 events are returned, newest first.
- The user-facing link is the legacy `objectSearch.jspx?objects=` page: CTT links it from
  its own site and it survives `appserver` host changes.

## Rejected approaches

- Scraping the rendered `objectSearch` page: it is a JavaScript app with no history in the
  HTML.
- Pinning the version tokens and refreshing on failure: CTT deploys often enough that the
  pinned value would be wrong more often than right.

## Limitations

- No delivery estimate: the reply's fields for one, a time slot and a last day, come empty.
- Detection offers CTT only its own `PT` numbers. Mail from abroad reaches CTT when a caller
  names it, a provider names CTT, or a result gives Portugal as the destination of an S10
  item.
- CTT's numbers outside S10 stay with the universal providers.

## Testing

`npm run test:carriers:live -- carriers/ctt`. The unknown-number check needs
no env vars; set `CTT_DELIVERED_TRACKING_NUMBER` to also check a real delivered parcel, and
`CTT_INBOUND_TRACKING_NUMBER` for an item from abroad.
