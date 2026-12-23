# Hipobuy

Hipobuy (hipobuy.com) is a Chinese shopping agent: it buys from Chinese shops for buyers abroad,
gathers the goods in its warehouse and ships them in parcels by the line the buyer picks.
Link-only: a parcel's progress lives in the buyer's Hipobuy account, so the app links to its
parcel list and never fetches. There is no adapter.

## Numbers

Hipobuy names each parcel by its own waybill number: Y, the moment it was made (two-digit year,
month, day, hour, minute and second), four digits, then W and one digit. `hipobuy-1` takes exactly
that layout at high confidence. A Y and sixteen digits without the W suffix is left out: other
numbers of that length start with a date too, and the suffix is what sets Hipobuy's apart. The
line that carries the parcel gives it a number of its own, shown in the parcel's details in the
account; that is the number the line's tracker knows. GOFO France, which carries some of the
French parcels, answers by Hipobuy's number too. The samples and their sources are in
[`numbers.json`](numbers.json).

## Why there is no adapter

Hipobuy's parcel and tracking endpoints answer only a signed-in buyer: without a session token
they reply 401. No universal tracker lists Hipobuy.
