# Shengtong International

Shengtong International (盛通国际, 盛通快递, STIL), Guangzhou, carries goods from its Baiyun warehouse to Cambodia
by land, sea and air, and to Thailand, Malaysia and Indonesia. Its tracking page reads a JSON lookup, which the
adapter reads.

## How it works

1. `direct`: one `GET http://stilexpress.com.cn/AllTrack/Track?barCode={number}`, as the tracking page at
   `stilexpress.com.cn/track/` makes it. No cookie, token, captcha or account. The site serves plain HTTP only.
2. `retry`: one more request when the first fails to reach the site or hangs. The first gets half of the budget.

- An empty array is the tracker's answer for a waybill it does not know, which is not found. A reply that is not
  an array of scans is a changed route, and a non-200 reply is a moved route.

## Notes

- The tracker keys on the waybill's last eight digits: ST and ten digits, ST and the eight, and the eight alone get
  the same scans. Each scan names those eight digits, which must be the number asked's; the two digits after ST
  are not checked.
- Scans run oldest first. Each is a wall clock without a zone, a scan type and a place, which often repeats the
  type after it. The adapter keeps the place without the repeated type.
- Clocks at midnight or at 59 minutes 59 seconds are placeholders for a date: the tracking page shows every scan
  as a date. Such scans keep their date only. Other scans keep their wall clock alone, as the warehouses in
  Guangzhou and Phnom Penh do not share a zone.
- The scan type gives the stage; `statuses.json` records each type.
- The note of a signing scan names the signer. The scan that makes the waybill notes a weight, over a tonne for the
  public sample: it may be a whole load's and not the parcel's, so the adapter leaves it out, as it does other notes.

## Limitations

- No delivery estimate. Loading and customs scans can carry an expected arrival at the destination warehouse, which
  the adapter does not read.
- No weight, service name, sender or recipient.

## Numbers

The sample is ST and ten digits, a shape Colis Privé's and Aramex's rules take, so detection does not name
Shengtong, and the adapter answers explicit selection. The sample and its source are in
[`numbers.json`](numbers.json).

## Links

The search link is the tracking page on stilexpress.com.cn, over plain HTTP as the site serves no HTTPS.

## Testing

`npm run test:carriers:live -- carriers/shengtongscm` tracks the public sample, or the number in
`SHENGTONGSCM_TRACKING_NUMBER`, and checks an invented waybill, or the one in `SHENGTONGSCM_UNKNOWN_NUMBER`, reads as
not found.
