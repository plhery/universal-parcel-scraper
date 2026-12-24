# Online Worldwide

Online Worldwide waybills are tracked on its own cargo tracking page.

Online Worldwide (欧莱国际货运), run by 广州市欧莱国际货运代理有限公司 in Guangzhou, ships goods from
China door to door, duties paid, to Saudi Arabia, the United Arab Emirates, Kuwait, Qatar, Oman,
Bahrain, Lebanon and India by air and sea, with offices in Riyadh and New Delhi. Its site is
online56.com.cn.

## Numbers

The tracker's placeholder shows one example waybill number of eleven digits. A single example does
not show how its numbers are built, and many carriers print eleven-digit runs, so there is no rule.
The adapter takes 6 to 30 letters, digits and hyphens.

## How it works

1. `direct`: asks `www.online56.com.cn/k5_api.php?bill_no=<number>`, the endpoint the cargo
   tracking page asks, without a session, key or CAPTCHA.
2. `retry`: a lookup that fails to reach the tracker, or hangs, is sent once more.

## Notes

- A record gives a status code and the scans, Online Worldwide's own in Guangzhou and then the
  delivering partner's in the destination, each with a place. The scans' wordings give the stage;
  the code, which only says in transit, delivered or exception, stands in when none is mapped.
- The endpoint answers a number it holds no record of like a record without status or scans, so
  that answer is no history, not a missing parcel. Another error code is inconclusive, a record for
  another number too; HTTP 429 is a rate limit and a block page a challenge.
- Scan times have no offset and are each facility's wall clock, in China or in the destination.
- The record names the destination country, by its short name for the United Arab Emirates. The
  delivering partner and its number are not given.

## Links

Tracking links carry the number as `sn` on the cargo tracking page, which runs the search on
load.

## Testing

`npm run test:carriers:live -- carriers/online-worldwide-logistics` tracks the placeholder's
waybill, or `ONLINE_WORLDWIDE_TRACKING_NUMBER` when set outside the repository, and checks an
invented number, or `ONLINE_WORLDWIDE_UNKNOWN_NUMBER`.
