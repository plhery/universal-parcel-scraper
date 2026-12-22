# Fixtures

The `-track` files follow the record a `detail` answer of 99minutos's tracker gives as
`remoteOrder`: the tracking id, the shop's internal key, the delivery type, the status code and
name, the country, the estimate and the origin and destination. The `-detail` files follow its
`remoteHistory`, oldest first, with each row's remarks and evidence flag. The tests wrap them in
the page's stream. Numbers, keys, clocks, addresses, stations, remarks and names are invented; the
UPS number is UPS's documentation example.

- `delivered-*`: a Mexican parcel from the order to the delivery, with two copies of one row
  whose clocks differ below the second.
- `colombia-*`: a Colombian parcel after a failed attempt.
- `international-track.json`: a shipment UPS carries abroad.
