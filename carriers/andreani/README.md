# Andreani

Andreani is Argentina's largest private parcel carrier. It delivers online orders and
business shipments across the country, to the door or to its branches. Tracked through the
lookup its tracking page makes.

## How it works

1. `direct`: one `GET https://tracking-api.andreani.com/api/v3/Tracking?payload={payload}`, as
   the tracking page's script sends it. The payload is the query
   `{"idReceptor":1,"idSistema":1,"userData":"{\"mail\":\"\"}","numeroAndreani":"{number}"}`
   under AES-256-CBC, in Base64, with the key and IV the script's public settings give every
   visitor. The request carries the static token the script sends as `Authorization`. It needs
   no cookie, session or browser. The JSON reply has the parcel's current milestone and every
   milestone with the scans the page lists under it.
2. `retry`: the same request once more after a network failure or timeout, in the rest of the
   budget. The first try gets half of the budget, and at least nine seconds when the budget
   allows: Andreani usually answers in a second, but a lookup it has not served lately can take
   six.

- An unknown number is HTTP 206 with `null`, which the page reports as "No se encontraron
  resultados". A 404 or a redirect is a moved route.
- Andreani's web firewall answers a request it blocks with HTTP 500 and a block page, read as a
  challenge. A JSON 500 is a failed lookup.
- The service answers any text, and an unrelated input can bring back another shipment. The
  reply must echo the number asked.
- Recognition makes the same request.

## Notes

- Scan clocks are Argentina's wall clock with no offset. The delivery time the reply writes
  into its own summary sentence matches the delivery scan's clock. Argentina has a single zone
  without daylight saving, so the clocks are read in Buenos Aires time and get `-03:00`.
- A scan's description is its line as the page shows it, in Spanish, with the HTML as text.
  A line stages the scan, else the milestone it sits under, else the shared wording rules.
- A current milestone that ends the journey, such as `Entregado`, decides the stage. Otherwise
  the newest scan does.
- The scan's branch is its location.
- The line of a parcel held at a branch names it and the last day to collect: `pickup_point` and,
  while the parcel waits, `pickup_deadline`. Its address and `pickup_hours` come from Andreani's public
  list of branches (`https://apis.andreani.com/v2/sucursales`), read for a waiting parcel only and kept a
  day. The list repeats most branches for Andreani's other systems with test hours, so only its `B2C`
  rows open to the public count, by a name one row has. The shops that hand out parcels for Andreani
  (`Punto Andreani Hop`) aren't in it.
- A line keeps the names and phone numbers it gives; identity-card numbers are stripped. The
  delivery address the reply gives for the round (`domicilioDestino`) is `receiver_address`, and its
  driver `courier_name`.
- `fechaEstimadaDeEntrega` is a sentence. While the parcel is on its way it can promise a last day
  without a year ("Lo recibirás, a más tardar, el 28/12"), the expected delivery: the year is the one
  nearest the newest scan. A late parcel keeps its day, but not that of a missed visit or of the wait at a branch, and once a branch gave the parcel up only a later one. A round that says it comes today ("Hoy te visitaremos") gives its own day
  instead. Once delivered the sentence tells the delivery's clock.
- The sender is the shop the reply names, and the service the one of the shop's contract. The rest of
  the merchant's account, the driver's identity number, the coordinates, the help texts and the remarks
  in the reply are not kept.
- The reply names no country. The network delivers in Argentina alone, which is the destination except on a
  return ([homeDestination.ts](../../places/homeDestination.ts)).

## Limitations

- Only the history the page shows to a visitor who is not logged in.
- No weight or scan code.
- After a missed visit `procesoActual.observaciones` can hold a text. It isn't read, as nothing shows whether it
  speaks of that parcel or stands there for everyone.
- `www.andreani.com` blocks some networks outright, while the tracking service behind it still
  answers them.

## Numbers

Andreani shipment numbers are fifteen digits starting `36000`, `31000` or `30000`. Lookups
archived from Andreani's tracker and from the tracking service behind it show all three, and no
other carrier's known numbers start that way, so `andreani-1` suggests Andreani for them at low
confidence: BRT and Yunda print fifteen digits too, and recognition asks the candidates. Older
lookups also show fifteen digits starting `90000` and lettered references of merchants, which
stay unclaimed.
The tracker also knows numbers of a `G` and fourteen digits and of a `U` and eight digits.

## Links

Andreani's notification emails link one shipment at `andreani.com/envio/{number}`, and archived
lookups use the same path on `seguimiento.andreani.com`. The library reads the number from those
addresses and links that page. The site's firewall answers automated browsers with a block page, so
no automated check opens the link.

## Testing

`npm run test:carriers:live -- carriers/andreani`, with `ANDREANI_TRACKING_NUMBER` and
optionally `ANDREANI_UNKNOWN_NUMBER` set outside the repository.
