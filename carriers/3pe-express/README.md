# 3PE Express

3PE Express carries parcels from China to the United States and hands them to a US carrier for
delivery. Its site is 3peex.com.

## Numbers

The tracker says its numbers start with `3PE`, but it has found no public one, so no rule names it.
It also holds parcels under the 1ST group's `1ST` waybills that the group's own trackers miss; those
stay with FIRST LINE in detection, whose tracker answers most of them. The adapter takes 6 to 40
letters and digits with a digit.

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
  its wall clock in `local_time`.
- Scans are free text in Chinese or English, staged by the shared wording rules; the page's own
  delivered wording counts as a delivery.
- The row names the US carrier and its number. The result names them when the catalog knows the
  carrier and the number fits one of its formats. A brand with several networks, as GOFO, is the
  network the number belongs to.

## Testing

Set `THREE_PE_EXPRESS_TRACKING_NUMBER` (and `THREE_PE_EXPRESS_UNKNOWN_NUMBER` for the not-found
answer) outside the repository and run `npm run test:carriers:live -- carriers/3pe-express`.
