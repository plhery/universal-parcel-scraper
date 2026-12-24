# Pallex Italia

Pallex Italia, Italian Pallet Network from Fiorenzuola d'Arda, is the Pall-Ex group's express pallet network in Italy,
with its own depots and tracker. It is not Pall-Ex UK.

## Numbers

The tracker's own check takes IT and ten digits, or a depot's code and its reference. No public page shows a
consignment number, so there is no rule. The adapter takes IT and ten digits only: a reply to a depot's reference
cannot be checked against the reference asked for.

## How it works

1. `direct`: one GET, as the tracking page at `https://tracking.pallexitalia.it/` sends it, with no key, cookie or
   CAPTCHA: `https://tracking.pallexitalia.it/api/tracking/<number>?format=json`.
2. `retry`: one more try when a request fails to reach the tracker or hangs.

A consignment the tracker holds answers HTTP 200 with the consignment, the delivering depot and its outcomes. A
number it does not hold answers HTTP 500 with the message that the consignment was not found, naming the number.
Its other failures answer HTTP 500 too, so only that message for the number asked is not found; the message for
another number is inconclusive, and any other HTTP 500 is an unavailable tracker. A reply naming another number is
inconclusive.

The reply layout comes from the tracking page's script. No public page shows a current number, so no found reply
has been seen live.

## Notes

- An outcome's time is the depot's wall clock, without an offset, as the page shows it.
- An outcome is staged by its type, which the page's script names. An outcome without one is read by the progress
  bar's step names, then by its wording.
- The delivery estimate is the day booked with the recipient when there is one, else the forecast day, and none
  once the consignment is delivered.

## Limitations

- The delivery town is the recipient's address. The customer's references, cash on delivery, pieces, volume, the
  depot's phones and the outcomes' notes, whose meaning no reply has shown, are not read.

## Links

`tracking.pallexitalia.it/#track-and-trace/<number>` opens one consignment; the link rule reads the number from
the address's fragment.

## Testing

Set `PALLEX_IT_TRACKING_NUMBER` (and `PALLEX_IT_UNKNOWN_NUMBER` for the not-found answer) outside the repository and
run `npm run test:carriers:live -- carriers/pallex-it`.
