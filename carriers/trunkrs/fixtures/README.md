# Fixtures

The shipments follow the reply of `/v2/tracing/details`, whose shape two public captures show in
[packtrack's mocks](https://github.com/binnev/packtrack/tree/main/mocks), with the `stateHistory`
the tracking page's script reads, oldest state first. `delivered.json` goes from the shop's
announcement to a delivery at the neighbour's, after a day when nobody was at home, and repeats its
last state and its attempts as the service does. `out-for-delivery.json` has the driver's window,
route and position. `expected.json` is announced only and has no history, as in the captures.
`unauthorized.json` is the 401 body for an unknown number or a wrong postcode.

Numbers, names, addresses, postcodes, notes and clocks are invented.
