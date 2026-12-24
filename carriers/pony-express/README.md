# Pony Express

Pony Express (Пони Экспресс) is a Russian express carrier with sister companies in other CIS
countries. Their sites share one tracker, which reads the waybills of the whole network.

## How it works

1. `direct`: posts the number as `trace_ids[]`, with an empty `captcha_code`, to
   `ponyexpress.kz/local/ajax/track.php`, the lookup behind the tracking page of the Kazakh site.
   The reply maps each number asked to its scans, or to `false` when the tracker holds nothing
   under it, which is the only not-found answer.
2. `retry`: a read that fails to reach the Kazakh site goes once to the same lookup on
   `ponyexpress.by`.

- The Russian site puts every visitor through a ServicePipe JavaScript check and answers addresses
  outside its network's countries with HTTP 403. The Kazakh and Belarusian sites ask for neither,
  and their pages keep their reCAPTCHA off (`use_captcha` 0). A reply asking for a CAPTCHA, or a
  bot check page, is a challenge.
- The tracker matches a number only in the form the waybill prints it, hyphens included. Ten bare
  digits fit two layouts, two, four and four digits or nine digits and a check digit, so both are
  asked in one request and the one the tracker holds is followed.
- Each number in the reply is keyed by the form asked, which binds it to the request; the waybill
  a reference belongs to can differ.

## Notes

- Scans are staged by their Russian wording, as [statuses.json](statuses.json) records. The
  terminal the tracker appends in brackets becomes the scan's location; notices from its customer
  service name no place.
- Scans keep their terminal's wall clock: the reply gives no zone, and the network spans several.
  The tracker's order, not the clocks, says which scan came last.
- A row without a date is a step the page shows as awaited, and is left out.
- The planned delivery day is the estimate until the shipment is delivered.
- Who signed is read from the delivery's row, and the destination city. The origin city and the
  English wording are not.

## Numbers

Waybill numbers are ten digits printed with hyphens, two, four and four digits. Archived lookups
also show nine digits with a check digit after a hyphen, and e-commerce numbers: PN and eight
digits, E and fifteen digits, and RU with a date and a serial. Detection removes the hyphens, which
leaves ten-digit runs that many carriers print, so no rule claims any layout. The samples and their
sources are in [`numbers.json`](numbers.json).

## Links

The tracker takes up to 25 numbers as `trace_ids` on its tracking page, and older links put the
number in the path after `track/`. Both are read as links.

## Testing

`npm run test:carriers:live -- carriers/pony-express`

The live test tracks a public sample in `numbers.json`; `PONY_EXPRESS_TRACKING_NUMBER` tracks
another waybill, and `PONY_EXPRESS_UNKNOWN_NUMBER` checks the not-found answer.
