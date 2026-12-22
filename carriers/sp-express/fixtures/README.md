# Fixtures

Each page keeps the main part of the tracker's page for one number: the search form, the progress
rail, the current status, the partner box, the history, the order details and the Reference link.

`483230120060967.html` and `CZ000012511662.html` are the tracker's replies for those public
samples of `numbers.json`, an order and a Cainiao parcel whose histories are archived.
`not-found.html` is the search page it sends an unknown number back to, with its notice.

`delivered.html` and `in-transit.html` are synthetic: the same page around a history table, whose
classes come from the site's stylesheet and whose columns and wordings come from archived lookups.
`delivered.html` has a place column, a last scan that names who signed there and one scan repeated.
`in-transit.html` puts the places in brackets, with Polish partner scans, a hub scan dated at
midnight, a wording no map knows, a dash for a place and a reference in brackets. Their numbers,
names, places, postcodes and clocks are invented.
