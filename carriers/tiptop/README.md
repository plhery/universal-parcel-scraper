# TipTop

TipTop is the trading name of 义乌壹皓国际物流有限公司, a Yiwu company running cross-border small-parcel
lines, overseas warehouses and freight forwarding. The adapter reads its tracker's own lookup for
numbers of `YHC` or `YH`, twelve digits and `CN`.

## How it works

1. `direct`: TipTop's tracker is `http://yhwl.rtb56.com/track_query.aspx`, a tenant of the rtb56
   platform, which answers the platform's `GET /webservice/Service.ashx` lookup without a cookie,
   account or CAPTCHA. The adapter sends the same request as [YYpost's](../yypost/README.md),
   through the module the platform's adapters share. The host's HTTPS certificate has expired, so
   the adapter asks over plain HTTP.
2. `retry`: one more read when the first fails to connect or hangs. The first gets half of the
   budget.

- Only the entry whose `server_hawbcode` is the whole number asked is read.
- The tracker's unknown-number answer is a not-found. Its "Parameter error" is a schema failure
  and any other refusal is inconclusive. Redirects, 404s and browser checks are never read as a
  missing parcel.
- Recognition makes the same lookup.

TipTop's site no longer names the tracker: its tracking box posts the number to
`chinaparcels.com/track-trace`, ChinaParcels' universal tracker behind a Cloudflare check. The
[archived site](https://web.archive.org/web/20250514213157/http://tiptop56.com/-help/regsiter)
sends new customers to the tenant's registration page.

## The plan of a parcel to Europe

For a parcel to Europe the tracker shows the registration and the warehouse's arrival, then a plan:
every later step, up to the round and the delivery, follows the one before at a set interval, and
parcels to different countries get the same step in the same minute. The plan's first step is the
warehouse's departure, always 28 to 29 hours after the arrival, late in the evening too. The rows'
serial numbers follow the order they are written in, and those of a parcel's last steps come before
the registrations of parcels handed in weeks ahead of their clocks. The tracker shows each row once
its clock has come. No row names the delivering network, and readers answered that a parcel it
showed delivered had not come.

None of the plan is a scan, the rows whose clocks have passed included. The adapter knows them by
their wording, and the departure by its interval, and holds every one back as written ahead
(`written_ahead`, `planned_events`), so such a parcel stays at the warehouse's arrival. Providers' copies of the plan are set aside too. The
state the tracker sums a parcel up in, "Case Close" for one still on its round, follows the plan and
is not read.

A parcel to the United States leaves the warehouse minutes after its arrival and then has other
rows, which its carriers write: they are scans and are read whole.

## Notes

- A row's stated offset is the one its clock is on, except on the Chinese-worded carrier's rows in
  the United States, which state China's offset on their town's clock. Of the rows that state it,
  only the tracker's own, which carry its code, and those with a place outside the United States
  become instants. The others keep their wall clock.
- Those Chinese rows name their town among their words, in brackets. A town with its state and ZIP
  Code becomes the place.
- The stage comes from the wording: [statuses.json](statuses.json), then the shared rules.
- `channel_hawbcode` is the next forwarder's number. The delivering network does not know it, so it
  is not given as the parcel's delivery number.
- Who signed is `signed_by` once the parcel is delivered. The shop's order reference is not read.

## Limitations

No ETA, weight or service. The tracker names no delivering network for a parcel to Europe, so
nothing after its arrival at the warehouse is known.

## Numbers

The prefix spells Yihao, the company's name, and a tracker's TipTop page shows examples of `YHC`,
twelve digits and `CN` that TipTop's tracker answers, so that rule is high confidence. The tracker
also answers a number of `YH`, twelve digits and `CN`; two letters are a short prefix, and 17TRACK
lists another Chinese forwarder as YH, [Yihong Technology](../yihong-technology/README.md), whose
numbers no public page shows, so that rule is low confidence and recognition asks the tracker. `YNC`
typed for `YHC` is read as `YHC` ([`letterSlips.ts`](../../core/detection/letterSlips.ts)).

## Links

The tracking and search links open the tracker over plain HTTP. Its page ignores a number in the
address, so the number has to be typed there.

## Testing

`npm run test:carriers:live -- carriers/tiptop` asks for a public sample. `TIPTOP_TRACKING_NUMBER`
asks for another parcel and `TIPTOP_UNKNOWN_NUMBER` for one the tracker does not know, both set
outside the repository.
