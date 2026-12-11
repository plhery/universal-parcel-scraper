# Fixtures

`delivered.html`, `in-transit.html` and `not-found.html` follow the tracking page
`index.php?dc_syscon={id}` returns, as a public sample's reply and an open job's page showed its
markup: the status card with the tracking ID, the status and the units line, then the journey
newest first, each scan with its time at the offset the page states. `delivered.html` is a
delivered job, `in-transit.html` an open job at its delivering depot with its booked delivery,
and `not-found.html` the notice for an ID the tracker does not know.

Tracking IDs, references, depots, times and weights are invented.
