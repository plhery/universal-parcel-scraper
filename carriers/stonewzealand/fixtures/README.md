# Fixtures

Each is the tracker's `EmsApiTrack` record, in GBK, for a public sample in `numbers.json`, as received but for the
people and phones it names.

- `delivered.txt`: a parcel sorted in New Zealand, cleared in China and delivered by Yunda.
- `yto.txt`: a parcel cleared in China and left at a pickup point by YTO.
- `customs.txt`: a parcel at customs in China, with Yunda's waybill assigned and no Yunda rows yet, whole.
- `not-found.txt`: the tracker's answer for an invented waybill, ST and eleven nines.

The couriers' and collectors' names and mobiles, the recipient in the rows and in `SIGN`, and the stations' and
complaint lines' phones are replaced with placeholders.
