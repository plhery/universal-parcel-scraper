# Fixtures

`shell.html` is the tracking page's HTML before the circuit renders it: the markers of the head's
and the body's server components, and no component state. `shipment.html`, `loading.html` and
`not-found.html` follow the page the tracker renders into it, as the adapter writes it out: the
header naming the shipment over the history grid, oldest step first. The tests turn each into
render batches and serve them over a fake hub.

`shipment.html` repeats one step, files the office's file and the booked pickup after the pickup,
and has steps with a country and a town, a country alone and neither. `loading.html` is the grid
while the server looks the number up. `not-found.html` is the alert for a number the tracker does
not know.

Numbers, days and clocks are invented.
