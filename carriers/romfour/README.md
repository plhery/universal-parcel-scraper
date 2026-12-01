# Romfour

Romfour carries parcels by road between Romania and the rest of Europe, both ways. Its site has
a public tracker for the AWB on the receipt.

## How it works

1. `direct`: `GET https://romfour.com/urmarire-colet?awb=<AWB>`, the address the tracker's search
   form sends, which answers server-rendered HTML without a session, key, CAPTCHA or browser.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs. The first
   attempt gets half of the budget.

A found parcel adds a card with the AWB, its current status and its history. An AWB the tracker
does not hold gets a message naming it, which is the only not-found; a number it refuses gets a
message of its own, an invalid input. Recognition asks the same lookup. A reply for another AWB,
another message, another page, a browser check, a redirect or a refused request keeps its failure
kind.

## Notes

- The page is bound to the whole AWB by the search form's value and by the card's AWB, or by the
  number the not-found message names.
- Rows keep their wall clocks (`17.08.2026, ora 13:01`) with no instant, as the page gives no
  zone. The page lists them oldest first.
- A row's status is staged by Romfour's map, else the shared wording rules. "În așteptare", a wait
  the tracker gives no reason for, moves nothing and keeps the stage of the row before it. The
  card's label repeats the newest row's status and is the result's status text.

## Limitations

The one public parcel was registered and then waiting, so the wordings of later steps are not known
and are left to the shared rules.

## Numbers

The tracker's search box shows an example AWB of eleven digits, a length several carriers share,
so there is no rule. Detection never offers the carrier: parcels reach it by an explicit carrier or
a link to its tracker.

## Links

`urmarire-colet?awb=<AWB>` opens one AWB, so the catalog links each AWB there and reads such links.

## Testing

Set `ROMFOUR_TRACKING_NUMBER` (and `ROMFOUR_UNKNOWN_NUMBER` for the not-found answer) outside the
repository and run `npm run test:carriers:live -- carriers/romfour`.
