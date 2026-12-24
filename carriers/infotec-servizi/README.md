# Infotec Servizi

Infotec Servizi items are tracked on its own tracker.

Infotec Servizi, in the province of Cosenza, delivers mail and judicial notices, mostly for public bodies. It is on
the Italian Ministry of Enterprises' register of postal operators.

## Numbers

The tracking form takes letters, digits and separators, at least seven characters once separators
are removed. No public page shows a real number, so there is no rule.

## How it works

The tracking page asks `GET www.infotecservizi.it/tracking_proxy.php?ID=<number>` for JSON, without a session or
CAPTCHA. The adapter asks the number in upper case without spaces or separators, the characters the form ignores,
and reads the item's movements: their date, time and wording. A lookup that fails to reach the tracker or hangs
gets one more try.

- A reply of `0` is a number the service does not hold: not found. The page then offers Poste Italiane's search.
- An item without movements has no history yet.
- A reply with an `error`, HTTP 400 with the service's message, or an item whose code names another number is
  inconclusive. HTTP 429 is a rate limit. HTTP 403, or a web page in place of the reply, is the site's firewall
  or an unavailable tracker, never not found.

## Notes

- Movements carry no codes, so the shared wording rules stage them.
- The page shows a movement's date and time as they come, without a zone, so they are kept as a wall clock. A time
  of `nd` keeps the date alone. The script does not fix a date layout, so the parser reads day-first and year-first
  dates and refuses others.
- The item's code binds the reply to the number when it reads as one; a code without digits, such as a product
  name, binds nothing.
- The reply also gives the recipient, each movement's coordinates and a link to the delivery certificate. The
  adapter reads none of them.
- No public number is known, so the found reply is synthetic, in the layout the tracking page's script reads, and
  no rule offers Infotec Servizi.

## Links

The tracker takes the number only from its form, so no address opens one item.

## Testing

Set `INFOTEC_SERVIZI_TRACKING_NUMBER` outside the repository for a found item and run
`npm run test:carriers:live -- carriers/infotec-servizi`. The not-found check asks an invented number, or
`INFOTEC_SERVIZI_UNKNOWN_NUMBER` when set.
