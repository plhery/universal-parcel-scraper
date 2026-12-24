# Hermes Einrichtungs Service

Two-man delivery of furniture and white goods into the home by appointment, in Germany. A
different company and tracking system from Hermes Germany's parcel network
([`hermes-de`](../hermes-de/)).

## How it works

1. `direct`: one anonymous `GET https://myhes.de/api/request/auftragsdaten?parcelNumber=…`
   keyed on the Lieferschein (delivery-note) number.
   - The echoed `lieferscheinnummer` must match (spaces, dots and dashes stripped, uppercased),
     so a neighbouring order is never shown under the wrong parcel.
   - The lookup also takes a piece's 20-digit SSCC (`kollinummer`), as myhes.de's own page does.
     The reply then echoes only the order's delivery note, so a valid SSCC is the one number
     accepted without an echo. `canonical_tracking_number` is then the order's delivery note,
     an identifier different from the piece's SSCC, not a normalized form of it.
   - An HTTP 400 with a `kollinummer` validation error is the answer to a number the service
     does not take and to an order that has aged out. myhes.de shows "Keine Sendung gefunden"
     for both, so it is inconclusive with the reason `portal_not_found`, not an outage. Any
     other 400 is a failure.
   - A valid but unknown number returns HTTP 200 with a synthetic order whose `auftragId`,
     `auftragsart` and `statusjourneyDto` are all `null`. That is not-found; accepting it
     would create a parcel stuck at pending forever.

## Notes

- Only `auftragstatusdaten` (the customer timeline the carrier's UI renders) is read. The
  internal `statusdaten` stream has duplicate scans, other identifiers and non-customer
  wording, and runs ahead of the customer timeline — merging it would announce delivery early.
- The numeric `sendungsstatusId` is the authority; German wording is a fallback for unknown
  ids. Return and cancellation wording ("retour", "zurück", "storniert") maps to
  `failed_attempt`, not `returned`.
- Rows missing wording or booking timestamp are dropped; the rest are sorted newest first and
  the newest sets the status and the stage, so a summary in its words ("we are planning the
  delivery") is not read as a round. Hermes lists its timeline oldest first and can book two rows in
  one minute ("we'll call you to arrange the delivery", then "we could not reach you"), so the
  list is turned around before sorting and the later of them leads.
- Timestamps are kept as sent (`YYYY-MM-DD HH:mm`, no offset); the declared zone is
  `Europe/Berlin`.
- The estimate is `lieferdatum`, with the `lieferzeitfensterVon`–`lieferzeitfensterBis` window
  when both are clock times, else `hesBasicLieferterminZeit`. Once delivered, `lieferdatum` is
  the delivery day, so no estimate is returned and `delivered_at` is the delivery row's time.
  The day the recipient asked for (`wunschLieferdatum`) is not an estimate: Hermes confirms the
  final day itself, and a delivered order still holds the wish.
- The sender is the name the page shows: the specialist dealer's (`fachhaendler.name`), else
  `shopname`, else `name`. Nothing else in `versenderdaten` is read.
- The number alone unlocks the order, so treat it as a credential: never log it or put it in
  an issue.
- The place in the order's `abstellgenehmigung`, where the recipient allowed the delivery to be
  left, is the `delivery_note`. One with a telephone in it is left out.
- Not used: myhes.de's appointment endpoints, and its `empfaengerdaten` lookup, which gives the
  recipient's name and address only for the order's postcode.

## Numbers

myhes.de's FAQ gives the tracking number only as 16 to 25 digits, and says each sender sets its
own piece numbers (Kollinummern). Every archived delivery note has the same layout, though: the
year's last digit, the day of the year, six digits, `0000`, then three, five or seven digits. A
low-confidence rule suggests Hermes Einrichtungs Service for that layout, and recognition asks
myhes.de, since these lengths are shared with other carriers. A piece's SSCC tracks too, but no
rule claims it: its company prefix is the shipper's.

## Limitations

- No scan locations. `depotdaten` names the handling depot, not where the item was scanned, so
  it is not used as a location.

## Testing

`npm run test:carriers:live -- carriers/hermes` (no env vars). It checks the delivered
orders of the confirmed public records and the empty-order not-found for a wrong number.
