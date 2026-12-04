# NewPackets

NewPackets is a shipper whose site, newpackets.com, presents its own parcel tracking. 17TRACK lists it as a carrier;
Synctrack describes it as an aggregator. The adapter reads only the tracking page on its site.

## How it works

1. `direct`: one `POST https://newpackets.com/select.html` with the form field `ids=<number>`, the request the
   tracking page sends. No cookie, token, CAPTCHA or account is needed. The reply is JSON, `{code, msg, data}`, with
   one entry per number asked: a summary (`bean`, with `tracking_status`) and the rows (`detail`).
2. `retry`: one more request when the first fails to reach the site or hangs. The first gets half of the budget,
   so the retry fits in the rest.

- The entry must name the whole number asked in `tracking_number`; a reply without it is indeterminate.
- An entry with no summary, or the summary status `NotFound`, and no rows is the page's "Not found". Any `code`
  other than `"0"` is a refusal.
- The summary statuses the page's script names (`InfoReceived`, `InTransit`, `Delivered`, `Return`…) give the
  stage; rows are staged by the shared wording rules.
- Rows keep their wall clocks, with no instant, as the site gives no zone and its rows name no place. Rows without
  a time are left out.

## Certificate

newpackets.com still sends a certificate that has expired, which Node refuses. The adapter reads the tracker through
[trustingExpiredCertificate](../../core/transport/expiredCertificate.ts) with that certificate's SHA-256
fingerprint: it is trusted past its expiry for this host only, and only while its chain otherwise reaches one of
Node's roots. A renewed certificate verifies as usual. A different expired certificate fails as a transport error
until its fingerprint replaces the one in [adapter.ts](adapter.ts). The weekly canary cannot read the front door,
so it lists the carrier without probing it.

## Limitations

- No NewPackets parcel has been seen found: the found reply is read in the layout the page's script reads, and the
  rows' wording has not been seen.
- The reply names no last-mile carrier, place or delivery estimate.

## Numbers

No public page shows one of its numbers, so there is no rule and the corpus holds no sample. Detection never
offers the carrier: parcels reach it by an explicit carrier or a universal provider's carrier name. The adapter
answers any number of 5 to 50 letters and digits with a digit, the page's own limit.

## Links

The tracking page reads the numbers from its `nums` parameter, separated by commas, and looks them up on load. A
link naming more than one number is not read.

## Testing

Set `NEWPACKETS_TRACKING_NUMBER` (and `NEWPACKETS_UNKNOWN_NUMBER` for the not-found answer) outside the repository
and run `npm run test:carriers:live -- carriers/newpackets`.
