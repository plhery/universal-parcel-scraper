# Asiana Cargo fixtures

- `found.json` is synthetic: the reply's layout as the trace page's script reads it, for an invented
  waybill, 988-00000011, with an invented consignee. The station clocks in `eventDate` are invented in
  a format the adapter does not read; the page shows only their first ten characters.
- `listed.json` is Asiana Cargo's live reply for 988-12345675, the example waybill
  [jetcurrent](https://jetcurrent.vercel.app/airline/asiana-airlines) gives: Asiana lists it without
  a booking or an event.
- `not-found.json` is AirZeta's live reply on the same portal for that example, which AirZeta's
  records do not hold.
