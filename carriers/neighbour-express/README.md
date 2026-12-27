# Neighbour Express

The adapter follows the public tracking page's own split between two routes.

Return references beginning with NR, or N with R as the sixth character, are read through the
page's verified return route. The page obtains its own reCAPTCHA v3 token and posts the whole
reference. A compatible TRAWL capture helper reads the browser's decoded JSON and returns
selected tracking fields. The response must identify exactly one matching return label.

Every other reference goes to the shipment route over plain HTTP, as the page sends it: the
reference and a postcode field, which the page leaves empty when opened from a tracking link
and the service does not check. The adapter sends it empty, so no postcode is asked for. The
reply must name the whole reference as the package or its sub-order. An empty list or the
page's not-found code is a missing shipment; the route's retry-later answer is an outage. The
page treats a 900 row, or a 203 row in a history without one, as completion; the status map
reads both codes as delivered. Its services number their other steps differently: 520 is the delivery round in one
history and the delivery in another. So the map reads a row's words before its code, and a code used for two steps
only by its words. Rows it does not know are read by their English wording. Cities are kept as places,
and the shipment's destination, a path of country, province and town, gives the recipient's town and the
destination country; scan addresses, photos and signatures are left out.

Scan clocks keep each event's stated offset, including when it differs from the destination's
seasonal clock. A row whose zone is blank, as a shipment's first notice can be, keeps its wall clock,
dated by its place or the network's clock; a row without the zone field at all is a changed reply. Rule `neighbour-express-1` suggests Neighbour Express for N, two digits, T or E,
a digit, D and ten digits, the return labels' N, four characters and R with D in R's place. The
shipment route lists such a reference with its first row, the shipment data its own system
generates, and UniUni's tracker lists the same reference with a cross-border shipper's notice, so
UniUni is suggested too, after Neighbour Express, whose history starts earlier. HTTP recognition asks the shipment route about any reference
but a return label; the return route needs the browser. The other shapes overlap other carriers'
numbers, so no rule claims them. Public samples and their sources are in [numbers.json](numbers.json).

A rejected v3 score asks the native page for an AJ image challenge. The adapter can try one
fresh guest context while its budget holds another read; an unfinished check remains a
challenge. The AJ slider is not solved by this adapter. On the return route, empty or
unconfirmed histories do not establish that a parcel is missing. Malformed replies, transport failures and rate limits
stay distinct. Contacts, free-form notes, signatures, cookies and verification state are omitted.

## Testing

`npm run test:carriers:live -- carriers/neighbour-express`, with
`NEIGHBOUR_TRACKING_NUMBER` and optionally `NEIGHBOUR_UNKNOWN_NUMBER` for the return route
(TRAWL with the Neighbour Express decoded capture helper), and `NEIGHBOUR_SHIPMENT_NUMBER` and
optionally `NEIGHBOUR_UNKNOWN_SHIPMENT` for the shipment route, supplied outside Git.
