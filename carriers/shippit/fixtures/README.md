# Fixtures

Pages of `GET https://app.shippit.com/tracking/{number}` for numbers of archived tracking links, cut
down to the title and the data the server writes into the page (`__NEXT_DATA__`), without the hash
of the recipient's e-mail address and the repeated number asked (`key`). `delivered.html` is a
parcel collected from a post office, `waiting.html` one that waits at a collection point, and
`returned.html` the first two of an order's seven parcels that went back to the shop.
`not-found.html` is the page Shippit sends with HTTP 404 for a number it does not hold, without its
scripts and styles.
