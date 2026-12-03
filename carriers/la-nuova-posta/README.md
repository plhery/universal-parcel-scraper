# La Nuova Posta

La Nuova Posta items are tracked on its own tracker.

Gruppo La Nuova Posta of Rome runs a franchise network of private post offices for registered and
ordinary mail, judicial acts and parcels. The group and many of its franchisees, named "La Nuova Posta
di …", are on the Italian Ministry of Enterprises' register of postal operators.

## Numbers

The tracking form takes digits only, and its own example has thirteen. Before it looks a number up,
the tracker refuses any other length, a first digit other than 1, 2, 3, 4, 6 or 7, a second digit
other than 0, and zeros in the fourth to sixth digits; the adapter refuses them too. No public page
shows a real number, so there is no rule.

## How it works

The tracking page at `nuovaposta.com/tracking/<number>/` posts the number as `trackingcode` to
`posta.glnp.it/index.php/api/getTrackingInfo` without a session or CAPTCHA. The adapter posts it the
same way and reads the reply: the scans' times, wording and places, the item's status, the office
holding it for collection and the courier that delivers it. A lookup that fails to reach the tracker
or hangs gets one more try.

- `E9`, the tracker's code for a number of a valid shape that it does not hold, is not found. Its codes
  for a shape it cannot have issued, `E1`, `E3` and `E4`, are invalid input.
- An item listed without scans has no history yet.
- Another code is inconclusive. HTTP 429 is a rate limit, and another HTTP answer an unavailable
  tracker.

## Notes

- Scans carry no codes, so the shared wording rules stage them. The item's status leads when its
  wording names a stage other than transit.
- A scan's time has no zone and is kept as a wall clock, as the page shows it.
- The office holding an item is named, with its address, from the list on the tracking page
  ([offices.ts](offices.ts)); an office that list lacks is left unnamed. The office that took the item
  in is not read.
- A row can name the courier that delivers the item and its number. The result names them when the
  catalog knows the courier and its rules take the number; the link to the courier's site is not kept.
- The reply does not repeat the number, so it cannot be checked against it.
- No public number is known, so the found reply is synthetic, in the layout the tracking page's
  script reads, and no rule offers La Nuova Posta.

## Links

`nuovaposta.com/tracking/<number>/` opens one item.

## Testing

Set `LA_NUOVA_POSTA_TRACKING_NUMBER` outside the repository for a found item and run
`npm run test:carriers:live -- carriers/la-nuova-posta`. The not-found check asks an invented number,
or `LA_NUOVA_POSTA_UNKNOWN_NUMBER` when set.
