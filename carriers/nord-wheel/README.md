# Nord Wheel

Nord Wheel parcels are tracked on its own tracker.

Nord Wheel (Норд Вил) is a Moscow groupage and air freight carrier serving Russia.

## Numbers

Its waybills are numbered НФ-0 and seven digits, the layout its tracker's script describes and
its API specification shows. The library accepts only Latin letters and digits, so the full
waybill does not pass its input check; the tracker also accepts the digits alone, without the
prefix and leading zeros, and so does the adapter, which writes the full form back for the
tracker. That short form is a bare digit run and is not claimed, so there is no rule.

## How it works

The tracking page posts `code`, the waybill as НФ-0 and seven digits, to
`nordw.ru/ajax/track-consignment/` as an Ajax form, with a reCAPTCHA token in `X-Nordw-Recaptcha`.
The adapter posts the same without the token, which the tracker refuses, and reads the reply's
waybill, its origin and destination terminals, its status wording and its days. A lookup that fails
to reach the tracker or hangs gets one more try.

- A reply without terminals or days, flagged `Y`, whose wording is "Информация не найдена…" ("no
  information found"), is a waybill the tracker does not hold: not found.
- A waybill with its terminals and no day that has come has no history yet.
- `status` "error" with "Не удалось пройти проверку на спам" ("the spam check was not passed") is the
  tracker asking for the token: a challenge.
- A reply for another waybill, without terminals but with another flag, wording or a day, or whose
  `status` is not "success", is inconclusive. HTTP 429 is a rate limit, and another HTTP answer an
  unavailable tracker.

## Notes

- There is no list of scans. The request day, ready for collection and the handover become
  milestones, dated by their day alone as the tracker gives them, at the origin or destination
  terminal; a day still to come is a planned step. The expected delivery day is kept until the
  handover.
- The status wording is the current status, mapped from the wordings in `statuses.json`; one it does
  not know leaves the stage to the latest milestone.
- The not-found wording also says a technical failure is possible: the page shows the same words
  when its own request fails. The adapter takes it as not found only in the shape the tracker gives an
  invented waybill.
- The found reply is the tracker's own, for a waybill from the API specification.

## Links

The tracker reads the number from `n` on `nordw.ru/tracking/` and writes the full form in its field.
A pasted link is read for its digits.

## Testing

Set `NORD_WHEEL_TRACKING_NUMBER` outside the repository to a found waybill's digits and run
`npm run test:carriers:live -- carriers/nord-wheel`. The not-found check asks an invented waybill, or
`NORD_WHEEL_UNKNOWN_NUMBER` when set.
