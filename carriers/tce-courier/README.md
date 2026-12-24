# TCE Courier

TCE Courier (TCE Worldwide Services, of the TCE Holding group) is a Romanian courier for domestic
and international parcels, some of which it hands to partner operators. Its orders are tracked
on its TMS's guest tracker, under the order's ID.

## How it works

1. `direct`: `GET https://app.tceholding.ro/tms/trackings/review?id=<ID>`, the address the
   tracker's search box sends, which answers server-rendered HTML without a session, key,
   CAPTCHA or browser.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs. The first
   attempt gets half of the budget.

A found order shows a card with its ID, its codes, its origin and its destination, then its events
twice, in order of time and grouped by operator; the first view is read. An ID the tracker does not
hold gets an alert, which is the only not-found. Recognition asks the same lookup. Another
alert, another page, a browser check, a redirect or a refused request keeps its failure kind.

## Notes

- A found page is bound to the whole ID by the card's ID. The alert names no ID, so it is bound
  by the address the reply answers: a reply for any other address is not read.
- Events keep their wall clocks (`2023-10-13 14:55:49`) with no instant, as the page gives no
  zone. Each names the TMS's status with its code (`Comanda Introdusa (101)`) and describes it in
  English; the description is the event's wording, the code its provider code. The map stages
  the codes seen; other events are staged by the shared rules on the description.
- The destination's breadcrumbs are its country, county and town. The country is read as
  `destination_country` and the town as the recipient's address. The origin, the order's codes and
  the operators are not read.

## Limitations

The one public order is a test order that was entered and went no further, so the codes and
wordings of later steps are not known and are left to the shared rules. The order's codes,
which can be a partner operator's numbers, are not handed over.

## Numbers

The IDs are sequential numbers of the TMS; the tracker's search box shows one of seven digits. Bare
digits like these are many carriers' references, so there is no rule. Detection never offers the
carrier: orders reach it by an explicit carrier or a link to its tracker.

## Links

`review?id=<ID>` opens one order, so the catalog links each ID there and reads such links.

## Testing

Set `TCE_COURIER_TRACKING_NUMBER` (and `TCE_COURIER_UNKNOWN_NUMBER` for the not-found answer)
outside the repository and run `npm run test:carriers:live -- carriers/tce-courier`.
