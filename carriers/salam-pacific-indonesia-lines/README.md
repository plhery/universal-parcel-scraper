# Salam Pacific Indonesia Lines

Select Salam Pacific Indonesia Lines explicitly and enter the full container number from the carrier's shipping paperwork. [mySPIL](https://myspil.com/) offers the public Track & Trace form.

## Retrieval

The adapter submits the guest search and reads the voyage table of the page: the vessel, the ports, and the departure, arrival and berthing with their printed local times. The rows come from the table's copy button, which also names the container each voyage carries, and that container must be the one asked.

The label of a clock says whether it happened. An `ETD`, `ETA` or `ETB` is an estimate and becomes a planned step; a voyage with nothing but estimates is `listed`, without history. An arrival is the ship's at its port, never the delivery.

The result reflects the voyage SPIL currently shows for that equipment, which can be a later one than the shipment's.

## Limitations

The page asks for a login for more than the voyage, so the container's own moves, such as its pickup, loading and discharge, are not read. Only container numbers are looked up; the form also takes bill of lading and tally sheet numbers.

## Testing

`SALAM_PACIFIC_INDONESIA_LINES_TRACKING_NUMBER=… SALAM_PACIFIC_INDONESIA_LINES_UNKNOWN_NUMBER=… npm run test:carriers:live -- carriers/salam-pacific-indonesia-lines`
