# Estafeta

Tracks individual parcels using a short tracking code or a full guide.
Reference, pickup-order and international searches use separate form options
and are outside this adapter's scope.

## How it works

A bounded GET must identify one parcel and its canonical guide. A second,
anonymous form POST retrieves history for that guide. Every date group must
identify the same guide, and the first scan must match the latest summary. A
day's later scans sit in a collapse that names the guide; a day with a single
scan has none, and the group's target, naming the guide, binds it instead.
No cookies, account bootstrap or API credentials are needed. Colliding codes
and multiple-piece guides require disambiguation and remain inconclusive.
Full guides retain their complete alphanumeric identity. A guide has 22
characters: twelve digits, two letters or digits and eight digits, or fifteen
digits and seven letters or digits. Detection names
Estafeta for a guide with a letter after the twelve digits. The short-code alias
is accepted only when the single-parcel response explicitly pairs both values.

## Notes

Scan clocks have no timezone. They remain local rather than being assigned one
zone across Mexico. The host archives these clocks and asks providers for dated
progress. Missing history stays inconclusive; a terminal summary does not
fabricate a scan. The generic unavailable-information page omits the requested
reference and does not prove absence. A guide whose label exists but whose
parcel Estafeta has not yet received has no scans; its notice is read as
registered without a history request. The service name is kept. The summary
shows the current step in red, with a "!" beside it, while the parcel is held
back, as when it waits to be scheduled for a round. It then dates that step's
newest scan, and the notice holding the parcel comes after it, so the summary
is matched to the step's scan and the newest scan gives the stage. Later the
step can show as under way while that notice is still the newest scan; the
summary is matched the same way, as it is while a delay on the road, such as
a blockage, is the newest scan. A held summary can also date the newest scan,
as when the hub marks the parcel fragile minutes after such a delay; that mark
is a notice, and the parcel keeps its stage. The history can leave out the
step's scan of the day the summary dates, such as the parcel's arrival at the
office that then holds it. The summary is then accepted when a notice holding the parcel
follows its clock on that day, or, when the history leaves out the step's whole
day, when every scan after it is such a notice. The summary can also name a step the history does
not list yet, after its newest scan, such as the parcel waiting at the office
minutes after the scan that sent it there. A known step short of delivery then
stands as the newest scan, on the summary's clock. A summary in transit that dates a later scan of the newest
scan's own step, in transit too, leaves the history as listed: the history has
not caught up with that scan yet.

A customer's report to Estafeta ("Reporte generado por el cliente") is listed among the scans, after the
delivery too. The summary keeps dating the scan before it, so the report gives neither the stage nor the
last update.

Estafeta writes "Recibido por estafeta" when it first takes the parcel in and again at later sites.
After an earlier scan under way, the receipt is `in_transit`.

A parcel held at an office has the office's name and address behind the link of its step
"Disponible en Oficina", also once it was collected: the `pickup_point`.

The summary names who took a delivered parcel (`Recibió`, `signed_by`, without the
three-letter code that can stand before the name) and the postcode of the scan it
dates, which that scan's town gains. Signatures, proof
images and report actions are excluded. The day Estafeta schedules the delivery
for is the expected delivery, also when the parcel is late, until it is delivered
or waits at an office past that day: the page keeps it after the delivery.

Recognition makes the same lookup. It is asked first for a parcel in Mexico, and for any other
only when a provider names Estafeta, since ten or 22 bare digits are printed elsewhere too
(`servedCountryLookupsOnly`). A full guide with a letter is asked about from anywhere. A found parcel, or a label Estafeta has not yet received, confirms the number;
the generic page leaves it unknown, as Estafeta's own empty answer (`portal_not_found`).

Links to cs.estafeta.com's home page and its `Tracking/searchByGet` page, in any
language, name Estafeta; its other pages name none.

## Live test

Set `ESTAFETA_TRACKING_NUMBER` outside the repository and run
`npm run test:carriers:live -- carriers/estafeta/adapter.live.test.ts`.
Optionally set `ESTAFETA_UNKNOWN_NUMBER` and `ESTAFETA_MULTIPIECE_NUMBER` to check
inconclusive unavailable information and multiple-piece guides.
