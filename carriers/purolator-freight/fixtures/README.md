# Fixtures

`delivered.xml` and `delivered-local.xml` are the replies
`freight.purolator.com/scripts/cgiip.exe/protracexml.htm` gives without a login for two public
samples in [`numbers.json`](../numbers.json): the PRO, the bill of lading and purchase order
numbers, the shipper's and consignee's towns and terminals, the pallets, pieces and weight, the
delivery's clock and status line with the signer, the lifecycle and the history newest first.
The purchase order number and the signer's name are replaced by placeholders.
`delivered.xml` runs from the pickup request across the country; `delivered-local.xml` is a
delivery within Toronto, with an appointment notice and a trailer row after the delivery.

`not-found.xml` is synthetic: the error document Carrier Logistics' trace gives for a PRO it
does not hold, as Ross Express's, Dohrn's and Frontier's do, written for the first sample's PRO.
