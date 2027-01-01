# Danniao Express

Danniao Express parcels are tracked on its own tracker.

Danniao Express (丹鸟速递), run by Zhejiang Danniao Logistics Technology in Hangzhou, delivers
parcels in China. It began as Cainiao's own delivery brand, which shoppers know as Cainiao Express
(菜鸟速递), and now runs on STO Express's systems, with its own tracker and waybill numbers. Its site
is danniao.com.

## Numbers

Its waybill numbers are fifteen digits, as the label example in its archived open-platform documentation and
the numbers kuaidi.com's Danniao page lists show. Those numbers start with 61 or 62, and so does a parcel its
tracker answered that a reader filed as Cainiao Express. Many Chinese carriers print fifteen bare digits, so the
rule for 61 or 62 and thirteen more digits is low confidence, and recognition asks Danniao only about a parcel
in China, first among the Chinese carriers whose rules take the number, since none of their numbers starts so.

## How it works

The home page asks `dnedi-api.sto.cn/logisticsDetails/lpcPackPubQuery?mailNoList={numbers}` without a
session or CAPTCHA and lists the reply's row per number: the parcel's status and its scans with their
wording, time, city and action, newest first. The adapter asks the number alone and reads its row. A lookup
that fails to reach the tracker or hangs gets one more try.

- A number of the wrong shape gets `mailNoError` (运单号有误, "wrong waybill number") and a well-shaped one
  the service does not hold `mailNoNoMessage` (未查询到运单信息, "no waybill information found"): both are
  not found.
- A found row without scans has no history yet. Another error, or a reply without a row for the number, is
  inconclusive. HTTP 429 is a rate limit, and another HTTP answer an unavailable tracker.

## Notes

- Scan sentences are Cainiao's and STO's, which name the courier with a mobile, the trunk line's driver and
  the station with its phone. The adapter shows them without their thanks, with the reader ZTO's relayed
  sentences use. A delivery gives who signed (`签收人` or `签收地`, such as family or a neighbour, but not
  `送货上门`, to the door) as `signed_by`, and a station keeping the parcel is its `pickup_point`. The courier of
  the round is `courier_name` and `courier_phone`; the trunk line's driver isn't.
- Actions stage the scans. A shop's warehouse steps before Danniao collects the parcel (`CREATE`,
  `FCS_SEND_STORE`, `WMS_*`, `CONSIGN`) are registered; Danniao's collection (`DANNIAO_ACCEPT`) is accepted;
  its sites' arrivals and departures, loading and the trunk line's steps (`TMS_AC_*`, `TMS_SITE_*`,
  `DIS_VEHICLE`, `TRUNK_*`) are in transit. A parcel sent back as asked (`TMS_CANCEL_SUCCESSED`, then
  `INVERSE_*`) is an exception on its way back, whatever scan it gets, and returned once the sender signs. The courier's round (`TMS_DELIVERING`) is out for delivery, or an
  exception when its sentence says the parcel is being stopped (`包裹已发起拦截`), and its delivery signed for
  (`TMS_SIGN`) delivered. A Cainiao station or another point taking the parcel in for collection (`STA_INBOUND`,
  `INBOUND`) is ready for pickup and the recipient collecting it there (`STA_SIGN`) delivered. The shared wording rules stage other actions. The
  parcel's `SIGN` status sets it delivered.
- Scan times are China wall clocks without an offset, read as `+08:00` times like the other Chinese domestic
  carriers.
- The found reply in the tests is synthetic, in the layout of a live reply.

## Links

Tracking links carry the number as `mailNoList` on the home page.

## Testing

Set `DANNIAO_TRACKING_NUMBER` outside the repository for a found parcel and run
`npm run test:carriers:live -- carriers/danniao`. The not-found check asks an invented number, or
`DANNIAO_UNKNOWN_NUMBER` when set.
