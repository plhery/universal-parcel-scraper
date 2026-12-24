# Singapore Post

The adapter uses the tracking site's anonymous JSON event endpoint. The site
executes reCAPTCHA before submitting its form, but its event request contains
only the tracking number. No browser session or account is needed for this
endpoint.

Mail scans supply offsets; Speedpost scans can omit them. The adapter keeps
offset-free scans as `local_time`, retains the portal's newest-first sequence,
and leaves `last_update` empty when the latest scan has no verified instant.

`SGITEM` in a scan's location is not a place: SingPost puts it on the scans it
relays from the post abroad and on its own despatch abroad and receipt of a
return. The relayed scans between the despatch (`DO`) and the return (`RS`,
`RT`) are the destination post's, written on its wall clock with Singapore's
offset, as Posten's own copy of a parcel to Norway shows.
The adapter reads them in the destination's zone (`time_zone_basis` `destination`)
and places them in that country. They name no office, so a destination of several
zones lends the one most of its people keep: the arrival at Jakarta's office of
exchange has Jakarta's digits, as Pos Indonesia's scans do.
From `RS` or `RT` on, every scan is the return's: under way, an exception, until SingPost hands the
item back, which it codes `FD` like a delivery and words "Returned to Sender".
Empty history for an existing item is inconclusive; only the explicit
identity-bound missing-item response means not found. For Speedpost items that
response carries a single row of dashes, whose status can be empty. A delivery
scan's time is the result's `delivered_at`. Speedpost names the service of an item; the reply's field
for mail stays empty, as do a guest's fields for the recipient, the references and the postcode of origin.

## Numbers

Detection names Singapore Post for the UPU S10 form ending in SG when its check digit passes. Some `LF` and `LT`
items are ones [4PX](../four-px/README.md) sends from China: 4PX is asked for them while Singapore Post knows nothing
of the item.
Parcels from China that Singapore Post delivers can also carry `CNSGS` and ten digits, which its
tracker answers. No public sample shows that layout, so a low-confidence rule offers Singapore
Post for it. Its next-day deliveries carry `SPNDD` and eight digits, and Speedpost Saver
parcels `SPQSHK` and nine digits, each offered the same way. The adapter has no recognition step, so recognition does not ask it. The samples
and their sources are in [`numbers.json`](numbers.json).

Run `npm run test:carriers:live -- carriers/singapore-post`.
Set `SINGAPORE_POST_TRACKING_NUMBER` outside the repository for a real parcel.
