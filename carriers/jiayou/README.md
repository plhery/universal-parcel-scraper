# JiaYou Express

JiaYou Express (佳邮国际) ships parcels from China to Canada by air and by sea; UniUni, Neighbour Express or Canada
Post delivers them in Canada. Tracked through the tracking page on its own site, which follows a parcel from the warehouse in China
to its delivery, the partner's rows included.

## How it works

1. `direct`: `GET http://www.jiayouexp.com/api/track/getCaptchaImage?key=<key>` draws a picture of four small letters
   and digits for a key the page makes up, and `GET /api/track/getJyTrackLog?code=&key=&trackingNumber=` asks with the
   number, the key and the code. A worker (`ocr-worker.mjs`) reads the picture with the shared text model, without the
   hook the picture's line starts in. A code answers one search and a wrong one spends its key, so a refused or unread
   code takes a new key and a new picture, up to four within the budget.

No account, cookie or browser is needed.

- The site serves no HTTPS, so the lookup goes over plain HTTP; the weekly canary, which speaks HTTPS only, lists the
  carrier without probing it.
- `data` holds an entry per number asked; the one read is the entry whose `trackingNo` is the number. An entry without
  rows in `fromDetail` is the tracker's answer for a number it holds nothing under, read as not found. 验证码错误 (a
  wrong code) and 验证码过期 (an expired key, HTTP 500) take a new picture. A reply that is not JSON is a browser check
  or a changed route.

## Notes

- Rows carry wall clocks without a zone, each on the clock of where it was written. Rows naming China or the
  warehouse's town are on China's clock, and Hong Kong's on Hong Kong's. The partners' rows name a town and its
  province and are on that province's clock, and the airport rows naming Toronto or Vancouver on that city's. Rows naming only
  Canada are written on either clock (a flight's booking from China on China's) and keep their wall clock alone. The
  border's approval of the parcel's data (CBSA) names only Canada and comes before the landing, often before the flight: it
  is given no place, and is dated on the clock of the city the parcel lands in, once a later row names it.
- Data rows name no place. JiaYou's own ("Parcel data received") is on China's clock. A partner's notice comes seconds
  after a row of JiaYou's, so the clock that puts it there is its own: China's, UTC or a Canadian province's. Away from
  such a row, a notice in UniUni's or Neighbour Express's own wording is on UTC, the instant UniUni's tracker gives it;
  a copy in lower case, or a notice written on two clocks, keeps its wall clock alone. Canada Post's notice keeps the
  digits of its own answer, Toronto's.
- The partner whose own newest row names it (UniUni, NB for Neighbour Express, or Canada Post) is reported as the
  delivery carrier, else Canada Post when JiaYou assigns the parcel a number of sixteen digits, else the one whose
  notice says it expects the parcel. UniUni and Neighbour Express track the parcel under JiaYou's number; Canada Post
  tracks it under the sixteen digits, reported as its delivery number. The number JiaYou assigns a parcel UniUni
  delivers is another of its own references.
- The tracker names no destination. Every JiaYou parcel goes to Canada, which is given once a row names a place there or
  a Canadian partner is known.
- `statuses.json` writes a booked flight's or sailing's date as `…`. Those bookings, and the partners' notices that
  they expect the parcel, move nothing.

## Limitations

- No delivery estimate, weight, sender or recipient.
- The partners' rows are copies; their own trackers show more of the last mile.

## Numbers

JiaYou's references are `JY` or `GV`, two digits, `CAA0`, a letter and nine digits, and detection names JiaYou for
them. UniUni's tracker follows them too, and Cainiao's follows the AliExpress ones from China, so AliExpress is listed
in `origins`. References of `JY`, two digits, `CA`, two digits, `A` and nine digits suggest JiaYou first, then UniUni,
and recognition asks JiaYou's tracker about them. The samples and their sources are in [`numbers.json`](numbers.json).

## Testing

`npm run test:carriers:live -- carriers/jiayou` tracks a public sample, or the number in `JIAYOU_TRACKING_NUMBER`, and
checks an invented number, or the one in `JIAYOU_UNKNOWN_NUMBER`, reads as not found.
