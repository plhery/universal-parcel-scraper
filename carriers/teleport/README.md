# Teleport

Teleport is the logistics arm of AirAsia, run by Teleport Platforms Sdn Bhd in Malaysia. It flies
air cargo and e-commerce parcels across Southeast Asia and runs Teleport Next Day, a domestic
delivery service in Malaysia. Its site is teleport.it, and its tracker is on teleport.asia.

## How it works

1. `direct`: one `POST https://global-api.teleport.asia/one-teleport-web-composite/api/v1/parcels/tracking` with
   `{"tracking_numbers": [number]}`, as the tracking page sends it, with `Content-Language: en` and the page's
   origin. There is no key, cookie or CAPTCHA. The number goes upper case and without spaces.
2. `retry`: one more request when the first fails to reach the service or hangs. The first gets half of the budget.

## Notes

- The service refuses an `Origin` other than `https://www.teleport.asia` with HTTP 403.
- It lists each number it holds under that number and leaves out the others: `{"data": []}` is not found. An entry
  for another number, a refusal under `error` and any other HTTP status are inconclusive.
- The page keys each row by its status code and remarks (`FO-NOT-HOME`) and names it from its status mapping, with a
  remark under the name. `statuses.json` copies that mapping with the stage each key gives. A failed pickup leaves the
  parcel with the shipper, so it stays registered. A key the mapping lacks is written as its code and remarks and
  takes the shared wording rules.
- Two names put in the hub's name; the adapter writes it there and gives it as the row's place. The page shows no
  place on other rows, and leaves out the airport code two other names hold.
- Rows come newest first, and the page takes the first as the parcel's status; the adapter keeps that order.
- A time with an offset, or a count of milliseconds, is an instant. One without keeps its wall clock in `local_time`:
  Teleport's hubs are in several countries, so it is not read as Malaysian time.

## Limitations

- No public number is known: the found reply is synthetic, in the layout the page's script reads, and its time
  format is not seen. The live check covers the service and its not-found answer.
- The origin country and delivery photos are not read. No delivery estimate or weight.

## Numbers

Its tracker shows numbers as TNTZ, 14 digits and MY. Teleport Next Day's own page gives TNX, eight
digits and MY. No public page shows a real number of either shape, so there is no rule and detection never offers
the carrier: parcels reach it by an explicit carrier or a universal provider's carrier name. The adapter takes 5 to
40 letters, digits and hyphens.

## Links

`www.teleport.asia/track?tracking_number=<number>` opens one parcel: the page looks up the numbers its parameter
lists when it loads. Teleport Next Day's tracking page embeds the same tracker.

## Testing

Set `TELEPORT_TRACKING_NUMBER` outside the repository for a found shipment and run
`npm run test:carriers:live -- carriers/teleport`. The not-found check asks an invented number, or
`TELEPORT_UNKNOWN_NUMBER` when set.
