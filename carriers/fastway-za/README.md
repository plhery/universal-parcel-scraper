# Fastway South Africa

The adapter covers the South African franchise's public label lookup when Fastway South Africa
is selected. Calling-card references that resolve to a different label require a verified alias.

## Retrieval

The public tracking page uses `/tracking-api21/`. Its JSONP envelope carries server-rendered scan
rows. The adapter reads the envelope as data and checks the complete label in the result heading.
The separate customer reference in the header is left out.

Scans keep the franchise's local clock, code, wording and location. A linehaul's code is the depot it
goes to and a receipt's the depot that takes the parcel in, so the map reads both by their wording. A second pickup after a depot
scan is a handoff in transit. A signature can be from a regional on-forwarder, so the delivered
stage also requires the explicit delivery wording, and only then is the name in the row who signed.
The tracker uses the same no-scans reply for
unknown labels and labels still awaiting their first scan.

## Numbers

Fastway's own tracker returned histories for labels starting B1 and D6 to D8, then ten digits,
which rule `fastway-za-1` suggests Fastway South Africa for. Those starting with D carry parcels
CN Express brings from China, whose tracker gives them as transfer numbers. BJ's Home Delivery's
numbers are a B and eleven digits too, and YTO's and Colis Privé's rules take a D and eleven
digits, so the rule stays low and recognition asks the tracker. Its no-scans reply is no parcel
under the label for recognition, since the tracker gives it to labels it does not know.

## Testing

`FASTWAY_ZA_TRACKING_NUMBER=… FASTWAY_ZA_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/fastway-za`
