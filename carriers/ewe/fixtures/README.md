# Fixtures

`lookup-delivered.json` follows the reply of the lookup the tracking page on www.ewe.com.au
makes, for an eMetro consignment of two articles, newest scan first, with the sender's and the
recipient's suburbs. `lookup-relayed.json` is the same lookup's reply for an Amazon-channel
parcel, with the scans it relays from EWE's delivery system, oldest first, without places and
with the driver's name. `lookup-not-found.json` is its answer for a number it does not know.

`lookup-order.json` is its reply to a public order number of `numbers.json`, a parcel to China whose
consignment and courier have numbers of their own.

Numbers, names, places and clocks are invented; in `lookup-order.json` the places and clocks are the parcel's own.
