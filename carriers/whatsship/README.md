# WhatsShip

Tracks WhatsShip forwarding references through the guest JSON endpoint called by [its branded tracker](https://www.whatsship.com/). Detection names WhatsShip for its order references, `WS`, seventeen digits and `DL`, a shape no other carrier prints.

The backend finds a reference only whole: another case, a digit off or a missing suffix is not found. Once a line such as YunExpress takes the parcel, the record's `OrderNumber` becomes that line's own number and the WS reference no longer appears in the reply. Such a record is kept; one that names another WS reference is refused.

The `direct` step calls the tracker’s 57track backend; `retry` repeats only a network failure. This integration follows WhatsShip references only. The backend’s partner waybills do not establish another carrier’s ownership.

The parser keeps dated scans and their stated offsets. Scans without an offset retain their local wall clock, also in a feed that puts a space between the day and the time. The host dates them on the place they name, else on the destination's clock once the parcel lands, else on China's, where the feed starts: its warehouse and airport rows before the flight name no place. The export clearance and the take-off are listed before the landing, although a landing in the United States shows earlier digits, so they take the clock of the airport the parcel left. Scans carry WhatsShip's node code, which names the step; the feed relayed for some partners' orders, such as YunExpress's, has no code: the map reads the wording it has recorded from that feed, also when a universal provider relays it under its own code, such as 17TRACK's `InfoReceived`, and shared English wording rules read the rest. WhatsShip's own arrival at its origin facility after that feed has moved the parcel is a hand-over on the way, so it reads in transit rather than as the acceptance. The response’s metadata timestamp is neither a scan nor an estimate. An exact missing-number reply is absence; empty history, malformed replies and verification remain distinct.

The website substitutes demo history when its API fails, so rendered results are not used. Proof-of-delivery links, contacts and partner aliases are omitted. Accounts and other reference families are outside this route.

`npm run test:carriers:live -- carriers/whatsship`
