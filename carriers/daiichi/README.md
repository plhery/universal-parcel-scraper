# Daiichi Freight System

Daiichi Freight System, Inc. (第一貨物株式会社), founded in 1941 and based in Yamagata, runs a
less-than-truckload network across Japan, with forwarding, warehousing and contract logistics. Its
site is daiichi-kamotsu.co.jp.

## How it works

1. `direct`: one `GET https://www.daiichi-kamotsu.co.jp/cgi/W3X05IM.php?KEY1={number}`, the page
   its tracker's form opens. It needs no cookie, token or browser.
2. `retry`: the request once more when it fails to reach the tracker or hangs. The first try
   gets half of the budget, so the retry fits in the rest.

- The page gives the number asked, its current state in red and its history rows. A number the
  tracker does not hold, or does not hold yet, gets the state `登録情報なし`, read as not found. A
  redirect or a 404 is a moved route, a firewall page is a challenge and a 429 is a rate limit.
- The table must carry the whole number asked.
- A number whose check digit does not match is refused before any request; the tracker would
  answer it with `入力番号エラー`, read as a wrong number.

## Notes

- Each history row is a milestone named by its heading, such as the branch that took the
  consignment in (`お預かり店`) or the partner carrier that delivered it (`配達会社`), with a day
  without a year, a minute, a step and a place. The step describes the event, or the heading when
  the row has no step.
- The year is the latest that does not put the day after the day following the lookup in Japan.
  Scans are read in Japan's zone.
- Newest first: a later minute goes first, and rows of one minute keep the tracker's order,
  reversed.
- The current state is the result's status when the map lists it; otherwise the newest milestone
  gives the stage. A listed state without history rows is a summary only, and a state the map
  does not list, without rows, is a listing with no history.
- A consignment handed to a partner carrier names the partner as the delivery row's place, and as
  the delivering carrier when the catalog holds it. The partner's own number is not shown. The
  branches' phone numbers and the parcel count are not read.

## Limitations

- No expected delivery, no codes, no signature and no proof of delivery.
- The tracker drops consignments after a period it does not state; an older number reads as not
  found.

## Numbers

Its inquiry numbers are eleven digits whose last digit is the remainder of the first ten divided by
seven. [Japan Post](../japan-post/README.md)'s numbers share that layout, so no rule claims it and
no recognition step asks the tracker. The adapter takes only numbers whose check digit matches.

## Links

Its site policy asks anyone linking to the site to contact the company first, so links open the
tracking page only.

## Testing

`npm run test:carriers:live -- carriers/daiichi`, with `DAIICHI_TRACKING_NUMBER` and optionally
`DAIICHI_UNKNOWN_NUMBER` set outside the repository.
