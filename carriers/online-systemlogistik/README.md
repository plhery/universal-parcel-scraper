# ONLINE Systemlogistik

ONLINE Systemlogistik shipments use enabled universal providers. There is no dedicated adapter.

ONLINE Systemlogistik, from Paderborn, is a cooperation of medium-sized German general-cargo hauliers. A partner haulier's consignment travels under the network's numbers and is tracked on this page, so members are not
separate carriers.

## Numbers

The tracker takes the colli's barcode, an SSCC with its 00 identifier, and the destination postcode, and answers
with the consignment's network number. The corpus holds a barcode from an archived lookup on the tracker. An SSCC
names whoever issued it, not the carrier, so there is no rule.

## Why there is no adapter

The site refuses plain HTTP clients with a 403. A browser that opens the tracking page and submits its form gets
the result, though one that opens the result's address first is refused too. One public barcode is known. An adapter
can follow.

## Links

The form opens `oslnet.de/sendungsverfolgung/?id=<barcode>&postCode=<postcode>`; the link rule reads the barcode.
The catalog's link template takes only the number, so there is none.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
