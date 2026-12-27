# GLS

GLS parcels in Germany, and in countries without a GLS network of their own in the catalog, such as
Belgium, through GLS Germany's tracker. Readers there see it, so it is named plain GLS, with GLS
Germany as an alias. Same GROUP recipient service as GLS Switzerland, so the
parser, status map and URL builders are imported from `../gls-ch/`; see
[gls-ch](../gls-ch/README.md) for the endpoints, identity checks and status
handling. This folder only adds what differs. [GLS Poland](../gls-pl/README.md)
and [GLS Austria](../gls-at/README.md), whose pages ask the same service, point
`tracking.adapter` here.

## How it works

`direct`: the `rstt029` overview, then, with the delivery postcode, `rstt028` with the parcel
number, postcode and `REQUEST` owner code. The overview's identity is validated before the
postcode is sent, so a wrong or expired number never transmits it. A request that fails to reach
GLS, or hangs, is sent once more, as in gls-ch. Without a postcode, the overview's status is the
whole answer, marked `summary_only`, which a fuller history from an enabled universal provider
replaces; an overview without a status asks for the postcode. GLS's page shows the overview to
anyone, so no lookup needs the postcode: a parcel recognition files here is tracked from
the overview until its owner gives it. The form still asks for it with a parcel number, so that
the scans come with the first lookup, and leaves it optional for a Track ID. GLS Poland and Austria, which read the same service, leave it
optional for theirs.

## Notes

- A GLS parcel number is 11 digits, printed with a check digit as a 12th
  (weights 3, 1, 3, … from the right, plus one). Nine other carriers share
  the 12-digit shape, so detection offers GLS for it only when that digit
  passes. GLS Germany comes first for those opening with 46, where FedEx's
  check digit also passes by chance; the GLS network of the reader's own country knows them too and is
  asked before it. GLS numbers are never 13 or 14 digits. GLS Netherlands' 14-digit
  parcel numbers reach this adapter for a parcel sent from there, and are read
  with the postcode as in [gls-ch](../gls-ch/README.md).
- GLS Denmark prints its own numbers: twelve digits from `0`, ending in a GS1 check digit, the
  same sum without the group's added one, so they never pass the group's check. The group's
  service finds a Danish parcel by one and keeps it under its Track ID, so detection offers GLS
  for that shape too, ahead of the carriers whose numbers carry no check.
- HTTP 404 is a not-found when the body has GLS's `lastError: E000` for an expired
  parcel or `E206` for a number it does not know. On the detail request, `E609` or
  `E800` means the postcode does not match the parcel the overview found: the
  answer is the overview's status, as without a postcode, with `dpd_postcode_verified: false`,
  so the owner sees where the parcel is and can correct the postcode, as
  on GLS Switzerland. An overview can name
  no owner; the detail request then goes without `tuOwnerCode` and still answers
  for the right postcode. GLS also answers `E609` to a malformed request,
  so gls-ch's tests pin the detail request's shape. Any other code, or a 404 without GLS's reply, is
  inconclusive: the service also returns 404 for challenges, which must not
  look like an expired parcel. That includes `E138`, which carries the same no-results
  words as `E206` but came for parcels GLS had shown an hour before. Delivered parcels
  age out of public history and then return `E000`.
- The postcode is the recipient's, in any country's format: the GROUP service
  answers for parcels GLS delivers across its network, and this carrier is
  where a GLS parcel from another country is filed. GLS refuses fewer than three
  characters or a symbol as a wrong format (HTTP 400) and answers any other
  postcode that does not match with a 404 error code, as for a wrong one. A
  Swiss or Liechtenstein postcode typed with its `CH-`, `FL-` or `LI-` prefix
  is sent as its four digits.
- While a parcel waits at a ParcelShop, the shop's hours come from GLS's directory as in
  [gls-ch](../gls-ch/README.md), or from GLS Spain's own tracker for a point it names.
- Scans are worded in the reader's language as in [gls-ch](../gls-ch/README.md), from an
  English request.
- The result's timezone is relabelled `Europe/Berlin`. Both services run on
  CET/CEST, so only the label changes.
- `recognizes(number)`, the adapter's `recognize()`, queries the overview on
  the `/DE/en/` variant. It returns false only for a clean not-found and
  rethrows everything else, so an outage never reads as "not GLS". It never
  sends a postcode. Carrier recognition uses it, the parcel is then tracked from the
  overview, and its owner is asked for the postcode (see [ROUTING.md](https://github.com/plhery/delivery-tracker/blob/main/docs/ROUTING.md)).
- `GLSGermanyTrackingError` keeps its name because
  `testing/expandedCarriers.live.test.ts` asserts it. The constructor also
  accepts a positional timeout.

## Limitations

- Recognition cannot tell a German parcel from a Swiss one. The overview is one
  group-wide service whatever its country path (the path only sets the language,
  but for the national numbers of [GLS Hungary](../gls-hu/README.md),
  [GLS Czech Republic](../gls-cz/README.md), [GLS Slovakia](../gls-sk/README.md),
  [GLS Slovenia](../gls-si/README.md) and [GLS Romania](../gls-ro/README.md), which exist only
  under their own paths),
  and its overview of a delivered parcel names no owner. When both networks
  recognize a number, the caller's country decides: Switzerland or
  Liechtenstein chooses GLS Switzerland, Poland GLS Poland and Austria GLS
  Austria, which are asked about eleven or twelve digits only then. Otherwise GLS Germany
  is chosen: it is the more common network, and its tracker takes any country's
  postcode, so it reaches the history of either network's parcel, and it is suggested before
  GLS Switzerland for a number both write. Group-wide `/EU/` and
  `/GROUP/` links come here too, as does GLS's short link `gls-group.eu/track/<number>`, which
  opens the `/GROUP/` page. So do links to the group tracker's pages for
  countries without a GLS network of their own in the catalog, such as Romania
  or Slovakia, and GLS Belgium's own parcel link
  `go.mygls.be/<language>/shipments/<id>/parcels/<number>`, except one whose number
  alone names a carrier, such as GLS France's. GLS Switzerland is also reached
  through a `/CH/` link or by picking it. GLS France still comes first when it
  knows the number, whatever the caller's country: its own tracker answers only
  French parcels, with the history and no postcode.
- No scans for a Track ID given without the delivery postcode.

## Testing

No live test in this folder. `npm run test:carriers:live -- testing/expandedCarriers.live.test.ts`
checks that an expired public number returns `GLSGermanyTrackingError` before any
detail request.
