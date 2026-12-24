# Credifin Logística

Credifin Logística parcels are tracked on its own tracker.

Credifin Logística, formerly Credifin Express, is an Argentine parcel network of franchised
branches based in Reconquista, Santa Fe.

## Numbers

The tracking code printed on Credifin's receipt is eighteen digits, ending in the receipt's
own number padded to ten digits. An archived reply of its tracking API shows one, with a
fifteen-digit label for the package that keeps the code's first eight digits. Both are bare
digit runs other carriers also use, so no rule claims them.

## How it works

The tracking page at `credifin.com.ar/seguimiento` asks
`thegroup.credifin.com.ar/public/api/guia/{number}` for the shipment, without a login or
CAPTCHA, then `/public/api/seguimiento/{label}` for one package's events and its delivery
record. The adapter does the same: it follows the package whose label was asked for, else the
shipment's first, as the page does, and reads the events' times, wording and places. A lookup
that fails to reach the tracker or hangs gets one more try.

- An unknown number answers HTTP 404 with "No encontramos tu envío": not found.
- A shipment without packages, or a package without events or delivery record, has no history yet.
- A shipment that names neither the number as its code nor as a package's label, events for
  another package, or a refusal is inconclusive. HTTP 429 is a rate limit, and another HTTP
  answer an unavailable tracker.

## Notes

- The page appends a Z to a time that has none and shows its UTC clock, so it shows the time
  as the tracker sends it. The adapter keeps every scan time as a wall clock, Z or not.
- Events carry a description and a coarser state. A delivered state sets the stage; otherwise
  Credifin's own descriptions, then its states, then the shared wording rules do. The origin
  branch and hub descriptions end with the place's name.
- A scan at a branch or a hub keeps the coordinates it was made at, which the reply gives beside
  the place's name. Those of a scan on the road or on the round are left out.
- The delivery record becomes a delivered event in the page's wording; the receiver's name it
  adds is the signer. The sender's and recipient's names and the recipient's address come from
  the shipment. Phones, the sender's address, the destination branch's details, attachments and
  remarks are dropped.
- The found shipment reply is synthetic, in the layout the page's script reads; the events
  reply is the archived public sample's.

## Links

Credifin's home page opens `credifin.com.ar/seguimiento/{number}`, the tracker's own address
for one parcel. Its former tracker on `tracking.credifin.com.ar` took the number as the whole
path; that host no longer answers.

## Testing

Set `CREDIFIN_TRACKING_NUMBER` outside the repository for a found parcel and run
`npm run test:carriers:live -- carriers/credifin`. The not-found check asks an invented number,
or `CREDIFIN_UNKNOWN_NUMBER` when set.
