# Komon Express

Komon Express (可蒙国际物流) is a Shenzhen forwarder running small-parcel lines from China to the
United States, the United Kingdom, Australia, Canada and Europe, handing parcels to local carriers.
Its site is komonexpress.com. The adapter reads its tracker's own lookup for numbers of KOMON, ten
digits and YQ.

## How it works

1. `direct`: the tracking page asks Komon's tenant of the rtb56 tracking platform, `GET
   http://kmgj.rtb56.com/webservice/Service.ashx`, without a cookie or account, and the adapter
   sends the same request as [YYpost's](../yypost/README.md), through the module the platform's
   adapters share. The host answers plain HTTP only.
2. `retry`: one more read when the first fails to connect or hangs. The first gets half of the
   budget.

- Only the entry whose `server_hawbcode` is the whole number asked is read.
- The tracker's unknown-number answer is a not-found. Its "Parameter error" is a schema
  failure and any other refusal is inconclusive. Redirects, 404s and browser checks are never
  read as a missing parcel.
- Recognition makes the same lookup.

## Notes

- The tracker keeps China's clock. Komon's own scans state its offset, those at the destination's
  airport too, and it is read. Scans its partners abroad type in state none and are dated on that
  clock with `carrier` as the basis, unless that would date one after the lookup: such a scan can
  reach the tracker before its clock time comes round where the parcel is. The delivering
  network's scans, which open with their place, state none either and keep their places' wall
  clocks, which their closing sentence repeats. Scans are in the tracker's order, or by instant
  when every one has one.
- Komon files each milestone with a code, its own steps in its English and the delivering
  network's in that network's wording. A scan is staged by its code, as recorded in
  [statuses.json](statuses.json), then by the shared rules.
- The delivering network's scans open with their place and postcode and close with a sentence
  after an arrow that repeats both. The status between them is the scan's wording, and the text
  with the sentence its `original_description`.
- Abroad, the tracker adds rows of its own without a code or place: "到达" (arrived) or "离开"
  (left) followed by its facility template, "【地区 城市】" (region, town), left unfilled. The
  template is dropped and the rows are staged by their wording. Its flight's departure and
  landing also come without a code, in English, and are staged by their wording too. iMile's
  scans abroad come without a code as iMile's step label, a comma and iMile's sentence, which
  iMile's map reads. Its run that ended before it reached the parcel ("Delivery, Route not
  completed") tried no door, so it is in transit, as on JS Express.
- `channel_hawbcode`, the delivering network's number, becomes `delivery_tracking_number`.
  Nothing in the reply names that network.
- Who signed is `signed_by` once the parcel is delivered, and places keep their postcodes. The
  merchant's order reference and the proof-of-delivery link are not read.

## Limitations

No ETA, weight, service or proof of delivery. The delivering network's scans have no zone.

## Numbers

A buyer's question shows KOMON, ten digits and YQ, and Komon's tracker answers it. It is one
sample, so the rule is low; recognition asks the tracker, which files the parcel when it knows it.

## Links

The tracking and search links open the tracker over plain HTTP, as it serves no HTTPS.

## Testing

`npm run test:carriers:live -- carriers/komon-express`, with `KOMON_EXPRESS_TRACKING_NUMBER` and
optionally `KOMON_EXPRESS_UNKNOWN_NUMBER` set outside the repository.
