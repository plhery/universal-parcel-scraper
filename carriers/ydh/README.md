# YDH

YDH is 义达跨境 (YDH Cross border (Shanghai) Logistics), a Shanghai forwarder that began with a
line from China to Japan and now runs direct parcel lines to Japan, the United States and Europe.
Its site is ydhex.com. The adapter reads its tracker's own lookup.

## Numbers

YDH's numbers are `YDH`, ten digits and two letters, `YQ` or `AZ` so far. Three public examples
are answered by YDH's own tracker, so `ydh-1` has high confidence. The partner that delivers a
parcel abroad gives it its own number, which the tracker shows beside YDH's.

## How it works

1. `direct`: the tracker at track.ydhex.com runs on the rtb56 forwarder platform, whose
   `GET /webservice/Service.ashx` lookup answers without a cookie, key or CAPTCHA. The adapter
   sends the request [YYpost's](../yypost/README.md) does, through the module the platform's
   adapters share, and reads the JSONP reply in its callback or bare.
2. `retry`: one more read when the first fails to connect or hangs. The first gets half of the
   budget.

- Only the entry whose `server_hawbcode` is the whole number asked is read.
- Recognition asks the same lookup about a waybill with a slip in its letters, such as YD for YDH.
- The tracker's unknown-number answer is a not-found. Its "Parameter error" is a schema
  failure and any other refusal is inconclusive. Redirects, 404s and browser checks are never
  read as a missing parcel.

## Notes

- Scans keep their wall clocks, in the tracker's order. Their `time_zone` is not read: scans in
  the United States are all labelled GMT-08:00 whatever the place and season, and so are
  Chinese warehouse scans on such a parcel. J&T Express Germany's rows, which the tracker copies
  in German once it has the parcel, are an hour behind UTC, as for [PRD](../prd/README.md): that
  gives the instant J&T Express Germany's own tracker gives the same scan, to the second, where
  Berlin's clock would put them two hours early. The neighbour
  their delivery names is `signed_by`. Poste Italiane's notice of the sender's data is on Italy's
  clock: read so, it falls on the minute of YDH's receipt of the same data. DHL Paket's rows and
  Hermes's announcement of a parcel for Germany ("Shipment created") are on Germany's, which gives
  the instant of the same steps in DHL's and Hermes's own answers.
- YDH files its milestones and its partner's with a code, whatever the wording: YDH's own in
  Chinese or English, the partner's relayed in its language. A scan is staged by its code,
  else by the wording recorded in [statuses.json](statuses.json), then the shared rules. DD
  covers a delivery the partner could not make or put off, so its wording decides. A German
  partner's rows name their places in brackets, so its round ("… ist unterwegs zur
  Zustellung") and its "[Recipient not found]" are read by their pattern. iMile's sentences
  after its centre's name in 【】 are read as iMile's own map reads them.
- A partner's feed can repeat one of YDH's own scans without its code or English wording, at
  the same clock. That copy is dropped.
- USPS's step at a facility can come twice at one clock and place, once naming the facility's
  kind ("Arrived at USPS Facility" and "Arrived at USPS Regional Facility"). The row that names
  it stays, by [Kun Express's rule](../kun-express/copies.ts).
- A label or electronic information recorded after the parcel moved is no step back.
- The partner's pickup worded as an acceptance ("The shipment has been successfully picked up")
  comes after YDH's scans moved the parcel, so it reads in transit. Only a first acceptance
  takes the parcel in.
- `channel_hawbcode`, the partner's number, becomes `delivery_tracking_number`, and the
  hand-off decides who is asked. The partner's name is not read: it can be a reseller rather
  than the network that delivers.
- `signatory_name` becomes `signed_by` once the parcel is delivered. The merchant's order
  reference is not read.

## Limitations

No ETA, weight, service, instant with a zone or proof of delivery.

## Links

The tracker's `track_query.aspx?track_number=` opens one number.

## Testing

`npm run test:carriers:live -- carriers/ydh`, with `YDH_TRACKING_NUMBER` and optionally
`YDH_UNKNOWN_NUMBER` set outside the repository.
