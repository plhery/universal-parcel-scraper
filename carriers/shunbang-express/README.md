# ShunBang Express

ShunBang Express (顺邦科技物流) is the parcel line of the Shenzhen cross-border group KJY (跨境翼),
running express and registered lines from China to the United Kingdom, Germany, Australia and the
United States and handing parcels to local carriers. Its site is shunbang.vip.

## How it works

1. `direct`: one `GET http://tracking.kjy.com/track_kjy?xfc={code}&shipment={number}`, as the tracker's form opens
   it, with no cookie or CAPTCHA. The host answers plain HTTP only. The server draws the answer into the page.
2. `retry`: one more request when the first fails to reach the page or hangs. The first gets half of the budget.

## Notes

- The code is the page's own: the number's first character moved three places along an alphabet the page writes into
  `#random_sign`, between two random characters of it. The tracker answers the same without it.
- The page gives one item per number, named in its title, which must be the number asked. An item marked as not
  queried, with the notice "We can't find any information about your single number", is not found; any other
  notice is inconclusive.
- A found item lists its rows newest first in English, to the minute; its copy text repeats them to the second, and
  the adapter takes those clocks when the two list the same rows. Rows give no zone and are written in China and the
  destination country: each keeps its wall clock in `local_time`.
- The copy text also gives the item's status code and destination country. The code the page files under Case
  Close, the section it marks as signed for, makes the parcel delivered (`statuses.json`); otherwise the rows are
  staged by the shared wording rules.

## Limitations

- The rows name no place. The page holds the last-mile number, which is read, and asks another address for that
  carrier's name, which is not asked: detection names it from the number. The order number and the transit days are
  not read.
- No delivery estimate or weight.

## Numbers

Both public numbers are SBEAA, ten digits and YQ. A low-confidence rule offers ShunBang for that layout and
recognition asks its tracker, which answers its own numbers; the adapter takes 5 to 40 letters, digits and
hyphens. The samples and their sources are in [`numbers.json`](numbers.json).

## Links

`http://tracking.kjy.com/track_kjy?shipment={number}` opens one parcel, but the tracker is HTTP only, so the catalog
opens the brand site, which links it.

## Testing

Set `SHUNBANG_EXPRESS_TRACKING_NUMBER` outside the repository for a found parcel and run
`npm run test:carriers:live -- carriers/shunbang-express`. The not-found check asks an invented number, or
`SHUNBANG_EXPRESS_UNKNOWN_NUMBER` when set.
