# trans-o-flex

trans-o-flex is a German and Austrian parcel network, much of it temperature-controlled
pharmacy freight. The adapter reads its guest tracker, which shows a shipment only with the
delivery postcode and house number.

## Numbers

trans-o-flex support quoted two numbers on the O2 help forum, each eleven digits, a hyphen and
thirteen digits. Shippers' links to the tracker pass the same barcode as twenty-four digits,
which end in `49` and the five-digit delivery postcode. Twenty-four digits is a length other
carriers share, but none of their samples has `49` in that place, so `trans-o-flex-barcode`
suggests trans-o-flex first for that layout, with low confidence. About one InPost number in a
hundred has it too; InPost's own preferred prefixes keep InPost ahead of trans-o-flex for those.
Recognition does not ask trans-o-flex, whose tracker needs the house number. A pasted tracker link
names trans-o-flex in either form.

The seventeen digits before `49` start with the shipper's own prefix and carry no check digit, as
the barcodes in links archived from the former tracker on `track.tof.de` show. A number quoted
without the postcode part is seventeen digits, DHL eCommerce's and Colis Privé's length, so no
rule claims that either, and the tracker asks for the postcode and house number whatever is typed.

A shipper's email can give the shipment's ten-digit reference instead. Ten digits is many carriers'
length, so `trans-o-flex-named` is a named-only shape: a text reads the reference as trans-o-flex's
only where it names trans-o-flex beside it, as in "trans-o-flex Sendungsnummer:".

## Links

The guest tracker at `www.trans-o-flex.com/sendungsverfolgung/tracking` takes the number as
`ref` with `type=barcode`, and fills it into its form. A shipper's link may also carry the
delivery postcode as `zip` and the house number as `streetno`; a kept link keeps those two
and its `type`, and the adapter reads them when none were typed. An app that keeps a parcel's link
but no house number builds the same link from a typed address with `capabilityUrlFromAddress` and
reads it back with `capabilityUrlAddress`. A first visit shows the terms
of use with a reCAPTCHA checkbox; the page only stores that they were accepted, and its lookups
carry no token.

A shipper's link for a reference passes it as `ref` with `type=ref`, or no `type`, which the page
reads as a reference, beside `zip` and `streetno`. The catalog reads ten digits from such a link as
trans-o-flex's when it holds the postcode, and keeps the whole link, the one address that opens a
reference with the postcode and house number filled in.

## Retrieval

The tracker is the web version of the trans-o-flex insight receiver app. Its guest search calls
`GET insight.tof.de/tracking/v2/shipments` with `ref`, `type`, `zip`, `streetno`, `lang=de` and
`detailed=true`, and the adapter makes the same request. The reply lists shipments with a
progress step from 10 to 50 and their scans, newest first. Scan clocks are the tracker's own
wall clock in Germany, read as Europe/Berlin unless the reply states an offset. The step gives
the status; a scan with delivery code 40, 41 or 42 gives the delivery time, as the tracker's
"Zugestellt am" does, and the delivery window gives the expected day and its hours. A shipment the
sender announced and trans-o-flex has not received holds one row, code `DEFAULT`, dated at the lookup itself: the adapter
reads its words as the shipment's state, `registered`, and lists no scan. The `receiver` block gives the
recipient's name, street with house number, postcode, town and country, and `sender` the shipper's name. The service
is read from `serviceMask`, a row of ones and zeros, by the places the tracker's script looks at (ThermoMed, Ambient,
Plus8 to Plus17).

## Non-obvious choices

- The postcode and house number are optional inputs that show more, so a parcel saved without
  them still goes to the universal providers. Asked without one, the adapter refuses with
  `input_required` before any request, because the service answers HTTP 404 "Diese
  Sendungsnummer ist mehrfach vergeben" without both, for unknown numbers too.
- A twenty-four-digit barcode ending in `49` and five digits carries its postcode, so only the
  house number is asked for then. It is searched as `type=barcode`; ten and seventeen digits
  go as `type=ref`, the tracker's default for a typed number, and need an Austrian four-digit
  or German five-digit postcode.
- An unknown number and a wrong address get the same "keine Sendungsdaten gefunden" notice, so
  that reply is inconclusive, never a missing parcel.
- With several shipments, the one whose reference, barcode or package barcode is the number is
  kept; otherwise the answer is ambiguous.
- The house number is private like the postcode: it stays out of errors, diagnostics and every
  universal provider's request.

## Limitations

No public number has a public address beside it, so the parser follows the tracker's client
code and its fixtures are synthetic. The meaning of scan codes other than the delivery codes is
not published: first scans such as `KWE`, `RWE` and `BLD` are staged by their wording, and an
unknown wording leaves the progress step to decide. The Android app (`com.tof.app`) is the same
client, and the build on APKPure still calls the retired `tracking/v1`. The sender portal
`my.tof.de` needs a customer login, and signed-in tracking needs an account activated with a
TAN sent by post.

## Testing

`npm run test:carriers:live -- carriers/trans-o-flex`, with `TRANS_O_FLEX_TRACKING_NUMBER`,
`TRANS_O_FLEX_POSTCODE` and `TRANS_O_FLEX_HOUSE_NUMBER` set outside the repository.
