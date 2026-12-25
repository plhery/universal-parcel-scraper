# Paxel

The adapter uses the [public tracking form](https://paxel.co/id/lacak-pengiriman)
through TRAWL, including its browser verification and session form token. It reads
the response to the form's whole AWB submission, rather than a rendered page prefix.

The timeline keeps its native order and its yearless source clocks. It does not
infer a year, time zone or delivery estimate. The answer remains partial so enabled
providers can supplement it with richer dated history. The courier, whom Paxel calls
a Hero, is named from the wording of their arrival or delivery. The result block above the
timeline names who took a delivered parcel and the recipient, whom it masks. The sender,
masked too, and the photo of the delivery stay out. The delivery's window has a day and a
month without a year, so it is not read. An invalid-AWB notice is inconclusive about
shipment existence.

Run the live tests with `npm run test:carriers:live -- carriers/paxel`.
