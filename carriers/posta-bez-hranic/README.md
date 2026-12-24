# Pošta bez hranic

Pošta bez hranic (FROGGATE s.r.o., [postabezhranic.cz](https://www.postabezhranic.cz/)) sends Czech
e-shops' parcels abroad and hands each to a local carrier in the destination country, such as Speedy,
DPD, DHL, SmartPosti, Österreichische Post, Cargus or Zásilkovna. Its tracker shows the parcel's state,
the delivering carrier with that carrier's number, and the scans the delivering carrier reports.

## Retrieval

The home page's form posts `packageNumber` and redirects with a 303 to
`https://tracking.postabezhranic.cz/detail-<number>`, a server-rendered Nette page that answers a
plain `GET` as well. The adapter asks that page in English, with one retry when the tracker cannot be
reached. The old tracker, `www.postabezhranic.cz/sledovani.php?sledovani=<number>`, redirects to the
same page and is recognised as a tracking link.

The number is the client's id in three to five digits, a hyphen and the shipper's own reference in
letters and digits, at most twenty characters as the form allows. The tracker matches it whole and in
either case, so `carrierTrackingNumber()` keeps the hyphen for this carrier: without it the digits do
not say where the client's id ends. The page's forms post back to its own address, which binds the
answer to the number asked, and the package box repeats the number.

Only the page's own notice ("either the package doesn't exist or You've typed invalid package
number") is not found. A verification page is a challenge, and any other page a schema error.

## Choices

- The heading's state comes from the number of the animation drawn beside it (`provider_code`):
  delivered and returned are mapped; any other heading falls back to the newest scan's stage.
- Scans are the delivering carrier's own wording, in its language or as its event codes. The map in
  `statuses.json` covers the wordings seen; the shared wording rules read the rest, and a wording
  neither knows keeps no stage.
- Scan clocks stay local wall clocks (`localClocks`). The page states no zone, and the delivering
  carrier scans in the destination country, not on the firm's Prague clock, so the adapter invents no
  offset.
- The delivering carrier and its number go to `delivery_carrier` and `delivery_tracking_number` for
  `deliveryHandoff`. The carrier is named only for Speedy, Österreichische Post and Zásilkovna, whose
  trackers take the number whole; DHL, DPD and SmartPosti stand for several national networks, so only
  their number is kept.
- A page with a state but no dated scans is a listed parcel (`NoHistoryError`) that still carries the
  hand-off.
- The target city is the recipient's address, unless a scan names the same place. The page shows no name,
  street or phone.

## Limitations

- No detection rule: the reference after the hyphen is each shipper's own layout.
- Headings other than delivered and returned have not been seen.

## Live test

`npm run test:carriers:live -- carriers/posta-bez-hranic` tracks the first public sample in
`numbers.json`, or `POSTA_BEZ_HRANIC_TRACKING_NUMBER`, and an invented number, or
`POSTA_BEZ_HRANIC_UNKNOWN_NUMBER`, as not found.
