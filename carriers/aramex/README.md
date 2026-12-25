# Aramex

Reads domestic and international shipment histories from the official tracking portal.
Detection offers a number of 10 or 11 digits only when the digits before the last, divided by
seven, leave the last digit. DHL Express and Blue Dart waybills pass the same check, so the shape
stays shared.

## How it works

An anonymous overview request returns a shipment card. Its matching number binds a signed
detail link, which is followed once on the same host. The detail page must independently
return the requested shipment number. No account, cookie bootstrap or browser is needed.
The portal may redirect that link once to a regional English tracking page; the signed
query must remain unchanged.

Recognition makes the same overview request and stops at the card. A card for the requested
number is known and Aramex's own "No results found" answer is unknown; any other page stays
inconclusive. Preflight then asks Aramex beside DHL Express about ten digits that pass the
shared check.

Global Shopper numbers can be submitted with an explicit Aramex selection. Their
numeric shape alone does not select Aramex automatically.

Aramex South Africa lets a shipper print its own waybill numbers, behind a prefix of its own and
up to 30 characters ([waybill API](https://nservice.aramex.co.za/Home/SubmitWaybillVThree)), and
the tracker files the shipment under that number in capitals. The adapter takes such a number of
letters and digits when Aramex is selected or a provider names it. Detection offers none: each
prefix belongs to one shipper.

Requests use an application user agent because the edge rejects Node's default user
agent on server networks. The same header is sent on the overview, detail and regional
redirect requests.

## Notes

The parser reads the history rows and the shipment type. It
reads the weight in kilograms, to the gram, only when the shipment has a single item.
From the progress rail it takes a single destination: its country, kept by name when it
has no known code, and its town as the recipient's address. Contact notes, payments, checks and network notices
stage nothing, so the status, its text and its time come from the newest other row. The customs
declaration's reference ("Shipment update: Code 1 | MRN: …") is left out. A row whose city reads "Aramex Update", "Aramex" or a stand-in keeps its country alone.
A row that says another carrier forwarded the shipment names that carrier and its number, which
become the delivery carrier once the catalog knows the name.
A shipment record Aramex has created before it has the parcel comes without a history table,
its rail at Created and its latest update at the page's empty date, 01 Jan 0001: the parcel is
listed without history. Without the table, any other page fails the lookup.
Cross-border dates have no offsets, so they remain local wall times. The New York Office's scans
are the exception: they keep New York's summer time, UTC-4, in winter too, since on New York's
own clock the page showed them before they happened. Invalid dates retain their text, and
incomplete scan rows fail the lookup. The app archives this direct evidence and asks providers
for a timestamped timeline before using it as a fallback.

## Limitations

The portal's local dates cannot establish freshness against another source. Signed links
are obtained anew for each lookup and are not stored in the result. A guest is shown no
recipient, estimate or signature: the page keeps further details for an account.

## Testing

`npm run test:carriers:live -- carriers/aramex`. Set
`ARAMEX_TRACKING_NUMBER` to check an authorized real shipment.
