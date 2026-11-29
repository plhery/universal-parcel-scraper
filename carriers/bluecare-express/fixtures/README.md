Pages of Bluecare Express's tracker, `GET https://www.bluecare.express/Tracking?trackingReference=<reference>`.
`delivered-gb.html`, `returning-ups.html` and `cancelled.html` answer public samples in
[`numbers.json`](../numbers.json): a parcel delivered in Scotland, a parcel UPS is sending back to
its sender, and a refused parcel being returned. The delivery line beside the progress bar and on
the delivery scan, the recipient's town and postcode, is replaced with `TOWN, POSTCODE` or
`TOWN ST, POSTCODE`, and the delivery town in the other scans with `Town`. The pages show no name;
the address stays behind the tracker's PIN, which was never used. `not-found.html` is the answer for
an invented reference. The tests derive the other pages from these.
