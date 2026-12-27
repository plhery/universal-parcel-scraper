# Metropolitan Warehouse & Delivery

Metropolitan Warehouse & Delivery is a US carrier that collects furniture and other large
items from vendors and delivers them to homes. Tracked by its twelve-digit tracking number
through the requests the tracker on gomwd.com makes.

## How it works

1. `direct`: three GETs on `https://main.gomwd.com`, the ones the tracker's script makes.
   `/Client/CheckTrackingId?trackid={number}` answers whether the tracker holds an order under
   the number. `/Client/TrackOrderWix_encryptUrl?trackingid={number}` answers with the path of
   the order's page under a key the tracker issues, and that page holds the history in its
   script's `historyTrans`. None needs a cookie, token or browser.
2. `retry`: one more attempt after a failed connection or a timeout. An HTTP status is never
   sent again.

- Only the check's `Tracking id does not exist.` is a missing order; any other refusal is
  inconclusive. The link answers for any number and the order's page fails with HTTP 500 for a
  number the tracker does not hold, so the check comes first.
- For some orders the check knows the number and the page says only that the tracking information is no
  longer available: inconclusive with the reason `tracking_withheld`, never not found.
- The tracker page asks for a captcha in the browser before it checks the number. The check
  itself carries no captcha answer.
- The order's page must show the whole number asked. A firewall page in place of a reply, even
  with HTTP 200, is a challenge; a redirect or a missing route is a moved tracker.
- Recognition sends the check alone. Its answer has no date, so a known order has no last
  activity.

## Notes

- Clocks are wall clocks without an offset, so they stay `local_time`. The page names a display
  zone, Central time, and an older version of it named Eastern time; it is a setting of the
  page, not the place of a scan, so no offset is derived from it. The catalog names Central.
- A row's stage comes from its event code. The delivery appointment's codes move nothing, and the
  paperwork codes, a document attached for the pickup or after the delivery, are left out; a code the
  map does not know takes the shared wording rules.
- The last appointment row gives the expected delivery: its day, or the seven days of a `WEEK OF` one. A cancelled or
  missed appointment leaves none until a new one is scheduled, as do a scan after its last day and a refusal, a failed
  visit or a cancelled order that follows it. The first date offered to the recipient is only an offer,
  so it is not read.
- The tracker writes the receiving hub as `Metro-<Warehouse>-Hub`, a placeholder it leaves
  unfilled; the event reads `Metro-Hub`. A row placed `In Transit` names no place and gets
  none.
- The service level, such as Room of Choice, the weight, given in pounds, and the destination's
  town, state and ZIP code are kept. The page also names the order's and the client's references,
  the delivering partner's PRO number, the item count and their volume. None of them is read,
  and the key in the page's address is not kept.

## Limitations

- No estimate before the delivery is scheduled, no delivery partner and no clock with an offset.
- Only the history is read, not the progress steps the page draws above it.

## Numbers

The tracker's script takes twelve digits and refuses anything else before it asks. Many of its
tracking numbers are a serial padded with zeros, so `metropolitan-warehouse-1` suggests Metropolitan
for twelve digits starting with 00, at low confidence among the other carriers that share the shape.
Its other numbers start with other digits, as FedEx's twelve-digit numbers do, so detection leaves
them to recognition. Recognition asks the tracker whether it holds the order beside the other
carriers only for a lookup in the United States (`servedCountriesOnly`): elsewhere twelve digits
are FedEx's, Vinted Go's or another carrier's, and the tracker holds none of them, so it is asked
once the others have all missed the number.

## Testing

`npm run test:carriers:live -- carriers/metropolitan-warehouse`, with
`METROPOLITAN_WAREHOUSE_TRACKING_NUMBER` and optionally `METROPOLITAN_WAREHOUSE_UNKNOWN_NUMBER`
set outside the repository.
