# Fixtures

Replies of `api/track/public/{PRO}`, the guest lookup Peninsula's tracking page makes, shaped
after the page's code and Peninsula's tracking API guide. The log lists the oldest row first,
as the guide's example does.

`delivered` goes from the pickup to the delivery manifest, repeats one row, and dates its
delivery only in its status line, which names the person who received it. It carries the
shipper, the consignee, a bill of lading, a purchase order and the terminals. `in-transit` is
on its way between terminals with an empty status line. `not-found` is the answer for a PRO the
lookup does not have, as the service gives it.

`delivered-summary` is the lookup's whole reply for the PRO TrackShip's Peninsula page gives: an
old delivery the lookup keeps as its status line, with its time, and no log. In the others,
numbers, names, references, places and clocks are invented.
