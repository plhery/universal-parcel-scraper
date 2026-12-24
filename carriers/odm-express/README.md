# ODM Express

ODM Express is a Mexican courier that carries parcels and freight to more than 250 destinations
in Mexico, in 24 to 72 hours or the same day, using the luggage holds of Omnibus de México's buses,
and sends shipments abroad. Its site is odmexpress.com.mx.

## Retrieval

One GET of the result page `/rastreo/?rastreo_fall=<guide>`, which draws the answer on the
server without a session: a card that names the guide, which must be the one asked, and its
movements, newest first, each with a heading, a day and clock and the branch's observation. An
unknown guide gets a notice that names it. The former page `/rastreo-2/` redirects here and loses
the guide on the way.

The observation is the scan. The heading above it groups more coarsely: every distribution centre
on the way is "En sucursal destino".

The days come without a year. A delivery row writes its day in full, and the other rows take the
year that keeps the page's order around it. A guide without a delivery reads as the latest year
that is not ahead of the read, so an undelivered guide older than a year is dated too late.

The clocks carry no zone and ODM's branches run on several of Mexico's, so each scan keeps its
wall clock. A row received at a distribution centre names it, which becomes the scan's place.
The observations also name the bus or route a guide went on, the employee who documented it,
the courier on the round and whoever took the delivery. The scan keeps the bus; the courier and
the signatory become the result's own fields, and the references and the employee are dropped.
The scanned receipt of a delivered guide is not read.

## Numbers

A guide is a letter and its serial. Labels print seven digits, and the tracker takes the serial
padded to nine, so the adapter pads it. The tracking link needs the nine digits typed. Many
carriers print a letter and a few digits, so there is no detection rule: select ODM Express or
open its tracking link.

## Testing

`ODM_EXPRESS_TRACKING_NUMBER=… ODM_EXPRESS_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/odm-express`
