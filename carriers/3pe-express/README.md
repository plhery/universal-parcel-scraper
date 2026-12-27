# 3PE Express

3PE Express carries parcels from China to the United States and hands them to a US carrier for
delivery. Its site is 3peex.com.

## Numbers

3PE's waybills are `3PE` and thirteen digits, or `1ST18` and nine digits in the 1ST group's series.
Its tracker answers both. The group's other `1ST` waybills are not 3PE's: they stay with
[FIRST LINE](../first-line/README.md), whose tracker knows a few of the `1ST18` ones too. The
adapter takes 6 to 40 letters and digits with a digit.

## How it works

1. `direct`: one POST, as the tracking page at `https://www.3peex.com/tracking.html` sends it, with
   no key, cookie or CAPTCHA: the number alone as `orderNos` to
   `https://erp.3peex.com/api/api-server/track/searchByOrgBillNo`.
2. `retry`: one more try when a request fails to reach the tracker or hangs.

The reply has a row per number. A row with `success` false and the tracker's message for a missing
number is not found; another failure, a refused lookup or a reply without the number's row is
inconclusive. The page takes up to ten numbers at once; the adapter asks for one.

The reply seen for a public number gives each scan's text and place in English without the
separate English fields; those come from the tracking page's script.

## Notes

- Scans are read as the page reads them: the time, the place and the text, in English where the
  reply gives it. Scans the ERP marks hidden are left out.
- 3PE's ERP keeps a scan's zone as an hour offset; a scan with one is an instant, one without keeps
  its wall clock in `local_time`. The ERP stamps "Delivery Failed" with its own +8 beside the last
  mile's rows in their town's offset, which would put it before the round, so that row keeps its
  wall clock too. Wall clocks are put in order on the offset of the nearest scan that states one.
- An agent's remarks in Chinese come without an offset, at "CN" and then at the country ahead, "US".
  Its staff type them in China: on an American clock, "goods collected, handed to the last mile on
  the next working day" would follow UPS's own scans. So a remark at a country ahead is an instant
  on China's clock, here and in 17TRACK's copy. UPS's scans in Chinese are bare phrases, not
  sentences, and keep the place's clock.
- Scans are free text in Chinese or English with the ERP's code. The wording decides, by
  [statuses.json](statuses.json) and then the shared wording rules, because the last mile's rounds
  can come under the code of a movement; the code stages a wording neither knows, such as an agent's
  remark in Chinese. UPS's scans in Chinese are shown in the English other parcels have for them.
- The code `LD` covers two steps: UPS's "Loaded on Delivery Vehicle" is the round, GOFO's "Loaded on
  Vehicle" a truck between two facilities.
- The row names the last mile and its number. The result names them when the catalog knows the
  carrier and the number fits one of its formats. A brand with several networks, as GOFO, is the
  network the number belongs to. Many rows name the 1ST group's line or an agent instead of the last
  mile; there the number alone names the carrier, when only one carrier's format takes it.
- A delivery's time, when its scan states an offset, is `delivered_at`; where USPS's or GOFO's wording says
  the parcel was left is the `delivery_note`.
- The order's `detail` gives the destination country; its other fields come empty.

## Testing

Set `THREE_PE_EXPRESS_TRACKING_NUMBER` (and `THREE_PE_EXPRESS_UNKNOWN_NUMBER` for the not-found
answer) outside the repository and run `npm run test:carriers:live -- carriers/3pe-express`.
