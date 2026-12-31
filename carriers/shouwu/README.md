# Shouwu International

Shouwu International is 上海守务国际, a Shanghai cross-border forwarder. Universal providers name
it SWE. The adapter reads the lookup its tracking page asks.

## Numbers

Its waybills are SWECN, twelve digits and YQ. The twelve digits open with the date. A parcel a
universal provider filed under SWE has that layout and Shouwu's own tracker answers it, and no
other carrier's rule takes it, so `shouwu-1` has high confidence. All its letters are Shouwu's own, so
a waybill typed with a slip in them, as SWENC for SWECN or Y for YQ, or with digits in or behind the
closing YQ, is read with its letters right
([`letterSlips.ts`](../../core/detection/letterSlips.ts)): the tracker knows it only so.

Readers also type a digit or two too few, or one too many. The tracker holds no such waybill,
so the adapter refuses it before asking. Since SWECN is Shouwu's own, `shouwu-mistyped` names
Shouwu for it, and the refusal tells the reader to check the number.

## Retrieval

The tracking page's script asks `POST
https://admin.shshouwu.com/api/freight/order/PubOrder/getOrderTrace` with `{"strs":[number]}`,
without a cookie, account or CAPTCHA, and the adapter sends the same request. One HTTP read, and
one more when the first fails to connect or hangs. Recognition makes the same lookup for the
numbers `shouwu-1` offers.

## Notes

- The lookup answers with HTTP 200 and `{"result":{"code":0},"data":[…]}`, one entry per parcel
  it has under the numbers asked. A number without an entry is what the page shows as not
  found, and the only not-found. Another code, as for a request it cannot read, is
  inconclusive; a redirect, a 404, a browser check or a reply that is not JSON is never read as
  a missing parcel.
- Only entries whose `order.orderNo` is the whole number asked are read. A reply naming another
  number only is inconclusive. The page lists every entry under a number; of two, the one with
  the newest scan is read.
- `order.traceStatus` is one of four codes the page labels Preparing, In Transit, Undelivered
  and Delivered. It decides the stage, as on the page. The page explains Preparing as a parcel
  at the warehouse and In Transit as anything from the handover to delivery in the destination
  country, so the newest staged scan refines a status within what it covers. Undelivered with
  another newest scan than a round, failure, pickup, return or problem, as while USPS still moves the
  parcel between facilities before its first round or once it left the depot days after a failed one,
  is behind them or ahead of them: the scans decide, unless one of them sent the parcel back. A status without
  scans is a summary. Scans have no code; the status map stages the wording seen on them, such as
  the warehouse's intake and processing as accepted, and the shared rules stage the rest.
  A last mile's sentence that Shouwu relays between the country's code and its own Chinese label,
  or "null", as "FR, Votre envoi a été distribué.,签收成功", is shown and staged as the sentence
  alone; the code is the scan's place. So is one with only that label after it, 运输途中 or 签收成功,
  or with Shouwu's delivery label 签收 before it. A sentence one line cuts at its start, "ms and is en route to the airport", is shown
  whole, as other lines give it, and a depot whose name is the template's own placeholder,
  "到达【地区 城市】", is left out.
  Colis Privé's relayed notices that its partner has the parcel, or carries it there, come beside
  that intake, before the parcel leaves the warehouse, and are accepted too. They name Colis Privé
  as the carrier that delivers (`delivery_carrier`), but not its number, and Colis Privé's page needs
  that number and the postcode, so the parcel stays followed here. On the line Yanwen
  carries to the United States, Yanwen's pickup and its data entry are accepted as Yanwen's own
  tracker reads them; Yanwen's label seconds after that entry repeats Shouwu's label word for word,
  a notice on the stage the parcel had, on Yanwen's clock rather than the label USPS made before
  the pickup. On
  some lines Shouwu writes its own rows in Chinese, through the flight and the clearance abroad;
  the delivering partner's "Your consignment has been picked up", or FedEx's "Picked up", after
  them is that partner collecting the parcel from Shouwu's depot, in transit, not a handover from
  the sender. A last mile's "STATIONED SHIPMENT" and "STATIONED LOCATED" after its failed
  delivery, or their Spanish "Envío estacionado" and "Estacionado ubicado", its station keeping
  the parcel, say neither that it waits for collection nor that another round follows, so they
  name no stage. The flight booked for the parcel ("Estimated time of take-off", "Scheduled
  flights", or Shouwu's own row naming the flight's day) is a forecast written before it flies, a
  notice on the stage of the scan before it. After a round the line goes on writing that it is open, in
  one fixed order and for days: those rows are notices on that round, which keeps its own day.
- After a row that sends the parcel back, a move or a round is the way back, an exception. A
  delivery after it, as DHL's "Shipment sent directly from parcel
  center to business customer" after its "Shipment will be returned to origin", is the return
  delivered to the sender: returned, which refines Undelivered and Delivered alike. A row that sends
  the parcel back after its return was delivered, as the line's "Return to sender" after DPD's, is
  that same return.
  iMile's return centre says the return as "【…】Shipment returned." and closes the order seconds
  later: both are the return under way. The order closed alone is a problem that names no return.
- iMile's round ends with its driver's reason in angle brackets, hours before the parcel is "Back To
  DS". "<Route not completed>" is no attempt: the parcel is in transit again, back at the station too.
- Shouwu's status turns Delivered once the last mile leaves the parcel at a pickup point, as iMile
  in Germany and DPD in France do. While that scan is the newest, the parcel waits there: the
  recipient's collection has a scan of its own.
- Shouwu writes "Carrier received the shipment" two hours to the second after the order data, and
  the page's status turns In Transit with it, days before the first facility scan. The row is
  part of the registration, and In Transit on registration rows alone stays registered. Written a
  day or more after the order data, the same row is the handover itself, an acceptance, which the
  first movement follows within a day. "Picked up by Shipping Partner" 12 hours and 18 minutes after
  the order data comes from the same timer, hours or days before the first scan, and is part of the
  registration too.
- Once the last mile has delivered, Shouwu adds its own "Shipment is out for delivery" two hours
  before the delivery, to the second, also for a parcel collected at a pickup point or loaded on
  the van later than that. It is no scan and is left out.
- Without such a receipt, the first "Shipment arrived at a carrier facility" right after the
  registration is the acceptance; later ones are on the way.
- One of Shouwu's agents sets every step after its warehouse's intake to a timer: the export
  clearance under "sz", then the arrival, both clearances, "During transportation", "During
  delivery" and "Shipment delivered to customer" under US. Each stands whole hours after the one
  before, to the second, and a job that runs every ten minutes writes it (`createTs`) right after
  its clock. No last mile appears, and readers answered that parcels shown delivered never came.
  These rows are not scans: they are held back as written ahead whatever their clocks, and the
  status, which follows them, is not read once one is there, so the parcel keeps the stage of the
  intake or the order data. Four of the wordings are the timer's alone; a row in words that other
  agents use is one when it was written within minutes of its clock, under US or at the minute and
  second of another such row. Providers' copies carry no write times, so only those four are set aside there.
- `traceTime` is epoch seconds, which the page shows in the visitor's zone without naming one.
  Shouwu's back office reads every scan's wall clock on Beijing time, a scan abroad's too, so a
  flight out of Shanghai reads hours shorter than it is. Each scan keeps the wall clock its epoch
  shows in Beijing as `local_time`, which Node lookups date on its place's zone; a scan in China
  keeps the epoch's instant. A scan stored from the epoch as its instant is taken over by its
  wording and place (`identity.ts`). The page reads the first ten digits, so the adapter reads
  milliseconds as the same second.
- Some rows abroad are the epoch's instant: iMile's rows in Italy (its 【centre】 sentences and a
  missed delivery's `<reason>` under the country's code) and an agent's own flight, clearance and
  hand-over rows under an airport's code in the agent's feed (`TRACE_TYPE_TAIL`). Their write time
  (`createTs`) falls minutes or a few hours after the epoch, hours before their place's clock
  would put them. The notes an agent writes in Chinese under the destination's code, as a delay at
  a Chinese port filed under GB, are written in China and read the same way. So are an agent's
  milestones without a place, in its template's words ("Shipment is out for delivery"): it writes
  the arrival and the clearances minutes after their epochs, hours before the destination's clock
  would put them, and the round out for delivery an hour or two after them on that clock however
  late it writes it. That last one stands for the hand-over to the last mile, a day or more before
  any delivery, so it reads as in transit, "Handed over to the delivery carrier"; the round's own row names its place. These rows give
  `time` on Beijing's clock. The airline's rows under an airport's code (`TRACE_TYPE_HEAD`) and the
  delivering partners' rows are wall clocks: a flight from Shanghai to Amsterdam would otherwise
  last five hours, and La Poste's and DHL's rounds would start at night. DHL's notice of the
  sender's data and its other rows before the flight name the recipient's town on most parcels and
  no place on some; they are on Germany's clock either way. Poste Italiane's notice of the same data
  is on Italy's: read so, it falls on the minute of Shouwu's receipt of the order data. Colis Privé's
  notices, in French or English and without a place, are on Paris's: read on China's, they would come
  before that receipt.
- Another agent's flight, clearance and hand-over rows, under an airport's code or without a place,
  are wall clocks that go into the back office like the airline's, and it writes them a day later.
  Its flight gives it away: read at the epochs, it leaves Guangzhou at 03:23 and lands at Amsterdam
  at 07:51, four hours later. Once a flight to a country five hours or more from Beijing's clock
  would land less than nine hours after it left China, the agent's rows from the landing on keep
  their wall clock, but those whose write time shows that they are the epoch's instant.
- The Spanish last mile's rows in the agent's feed, in capitals and without a place, as "IN
  DELIVERY", carry UTC's wall clock, which went into the back office as Beijing's: its manifest
  record comes eight hours to the second before Shouwu's receipt of the order data. They give
  `time` on UTC's clock. Stored rows keep their identity by the wall clock.
- An agent files "Customs clearance in progress" under `CN` after "The flight has arrived." in the
  destination, on some parcels again under the destination hours later. It is the import clearance,
  so its place is the destination.
- iMile's rows in Europe, filed under its centres, carry their own clock until Shouwu writes them a
  second time six hours later to the second: their local time turned into Beijing's with the summer
  offset, in winter too. From the first such write (`createTs`) on, every row at a centre stands six
  hours late, also one that comes only once, as the delivery. It is read six hours earlier, and the
  second copies fall on the first ones.
- A row under a country's code or without a place is the epoch's instant too when Shouwu wrote it
  (`createTs`) before the earliest instant its Beijing wall clock stands for anywhere in that
  country, or in the destination: a flight's arrival under US, written five hours after its
  epoch, would otherwise have landed thirteen hours after it. A code that names no country, as
  EU, stands for the destination: customs under EU read on Vienna's clock would have come after
  Shouwu wrote it. A row written later keeps its wall
  clock, unless even the earliest instant it stands for there comes after a newer row read at its
  epoch: customs written days late is then read at its epoch, not after the round out for
  delivery.
- A US last mile's rows are wall clocks on most parcels, and the epoch's instant on some. A row that names
  its town or facility tells: written less than eight hours after its epoch (`createTs`), it came before its
  digits had on any clock from UTC westwards. Every row of the agent's feed in the United States or
  without a place is then read at its epoch, those written in one batch a day late too.
- A scan's place is `traceLocation`, which the page leaves out and Shouwu's own back office shows
  before the wording. A country's code it opens with, as in `CN,` before a sort facility, is left
  out, and so is the empty one, the bare comma, before a last mile's town. A post office's ZIP
  code after its town and state (`SAMPLE TOWN, MI 00000`) becomes a part of its own
  (`SAMPLE TOWN, MI, 00000`), and an address stays as it is. A state before its town
  (`US,PA,Lebanon,17042`) goes after it, or the town would be read as the country of its name.
  A scan's clock is judged by a place without a digit alone.
- One agent files its rows under the recipient's town, the flight's take-off in China and its later
  landing included. A town both happen at is left out of the scans before the round: the map would
  show the parcel there before it flew.
- One scan can come twice in the same words, within a second or with one copy to the minute: the
  copy without a place, or with its country's code alone beside a named place, is left out, and so
  is the copy filed under the destination beside one under another country.
- FedEx's rows in the United States open their wording with the town, state, country and
  postcode (`SAMPLE TOWN, CA, US, 00000, Arrived at FedEx location`), a delivery's the
  recipient's. The wording is read without them: the place is `traceLocation` with that
  postcode, or the town, state and postcode where the row has none. A row stored with them in its
  wording keeps its identity.
- USPS's rows open their wording with their own `traceLocation`, a facility or a post office
  (`SAMPLE TOWN MI DISTRIBUTION CENTER, Arrived at USPS Facility`), and other last miles' rows with
  its town, which Shouwu can add to a row it first gave without (`Sampleville, Arrived at sorting
  center`). The wording is read without it, and a row stored with it keeps its identity. USPS's
  acceptance comes after the flight and the import clearance, so it is in transit.
- Rows filed under a code name their town in the wording alone: the last mile in Mexico's
  ("Sampleville,Your shipment has arrived at sorting center" under MX), an agent's in China
  ("China-Sampleville, parcel arrived at facility" under SZ) and USPS's facility under "us". The
  wording is read without it and the town is the scan's place, "Sampleville, MX". The Mexican rows
  stay on their country's main clock: nothing says they are on their town's, where Tijuana's or
  Cancún's differs. A code or a country before a wording ("HKG, Flight departure",
  "Mainland China, CN, Arrived at origin facility") is left out. A row stored with its place in its
  wording keeps its identity.
- A line writes "York" for New York: the landing it places there ("Package arrived at destination
  country") on a parcel to the United States is shown at "New York, NY".
- A US last mile's place can come with the offset of the row's wall clock after its state or its
  country (`SAMPLE TOWN;NY;-05:00`, `US-05:00`). The row is dated under that offset when the state or
  the country keeps it then, and its place is shown without it: a state's letters alone can be
  another country's, as Virginia's are Vatican City's.
- On the line into Europe, Shouwu writes a milestone's title and then its description, which can
  be the same words ("Out for delivery Out for delivery"), and a last mile's note can repeat its
  scan ("Delivery failed, Carrier note: Delivery failed"). Such wording is read once, and a row
  stored with it said twice keeps its identity.
- Shouwu also writes its milestone, a pipe, then the scan it stands for ("Shipment is out for
  delivery | Arrived at sorting center"). The milestone can run ahead of the parcel, so a scan the
  map reads on its own gives the row its stage.
- A last mile's notice can name the recipient's e-mail address, as DPD's "Predict information sent
  to: …". Results drop it, as they do for every carrier.
- Where USPS's or GOFO's delivery says it left the parcel ("Delivered, In/At Mailbox") is the
  `delivery_note`.
- The destination is `order.countryCodeTwo`. The status text (`traceStatusDesc`) and the
  destination's name are not read.
- The request carries the page's `x-locale`, `zh-cn` unless a visitor chose another language.

## Limitations

- No weight, service or last-mile number: the page shows none. It names the last mile only
  in the notices Colis Privé's line relays. It gives no estimate either; the expected delivery is
  only a day that a relayed scan books, such as the one a recipient asked DHL for.
- No delivery instant: scans give wall clocks in no stated zone.

## Links

`admin.shshouwu.com/track.html?q=` followed by the number opens a parcel. The customer portal on
sedel.com sends its tracking box there.

## Testing

Set `SHOUWU_TRACKING_NUMBER` to a waybill and optionally `SHOUWU_UNKNOWN_NUMBER` outside the
repository, then run `npm run test:carriers:live -- carriers/shouwu`.
