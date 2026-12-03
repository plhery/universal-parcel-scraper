# Mail Express

Mail Express items are tracked on its customer area's tracking page.

Mail Express Poste Private, part of Mail Express Group of Rome, is a franchise network of private
post agencies for registered mail, ordinary mail and "posta certa", sold online through
UfficioPostale.it. Its delivery is run by Post & Service, the [Spike](../spike-express/README.md)
network. The group's licensee is on the Italian Ministry of Enterprises' register of postal
operators.

## Numbers

The tracking form takes a 14-digit ID, or 12 digits, from the item's band. No public page shows a
real one, so there is no rule.

## How it works

The tracking page (`areaclienti-mailexpress.it/servizi_generici.aspx?a=tracingm`) is an ASP.NET
form; the page says it tracks the items of both Mail Express and Post & Service. The adapter reads
the page, posts its form back with the ID as `ctl01$iddi` and its `Cerca` button, without a cookie
or CAPTCHA, and reads the answer, which shows the ID back in its field. A lookup that fails to reach
the page or hangs gets one more try with a fresh form.

- An item the page holds fills its result table with the product code (`Tipo`, such as `RAS`) and
  the time Mail Express took it in (`Presa in carico`). That time is the result's one scan.
- An empty result table is an ID the page does not hold: not found.
- A row without a time has no history yet. An answer showing another ID is inconclusive.
- HTTP 429 is a rate limit; a redirect, another HTTP answer, including the server error a stale form
  state gets, or a Cloudflare block page is an unavailable tracker.

## Notes

- The page's script holds no template for an answer: its layout is that of a live answer, and the
  found fixture is synthetic in that layout. Any other row, field or section in an answer fails the
  lookup as an unreadable reply rather than reporting the intake alone.
- The intake time has no offset and is kept as a wall clock.
- No public number is known, so no rule offers Mail Express.

## Links

The tracker takes the ID only from its form, so no address opens one item.

## Testing

Set `MAIL_EXPRESS_IT_TRACKING_NUMBER` outside the repository for a known item and run
`npm run test:carriers:live -- carriers/mail-express-it`. The not-found check asks an invented ID,
or `MAIL_EXPRESS_IT_UNKNOWN_NUMBER` when set.
