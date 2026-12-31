# Evri UK

Domestic UK parcel history. Evri International stays under
[evri](../evri/README.md). A barcode's shape alone does not establish which
service owns it; select Evri UK explicitly or use its official tracking link.
Detection offers both services only when the barcode's last digit matches: a
letter counts as its ASCII code minus 63, mod 10, and the first fifteen
characters weigh 2, 1 from the left, summed mod 10. Archived barcodes with `A`
or `D` in the sixth place are Evri UK's and those with `C` Evri International's,
with one exception, so detection lists that service first without choosing it.
Barcodes opening `C00HHA`
appear only on Evri UK's own tracking links, so detection offers them to Evri
UK alone. Recognition asks both services about lettered barcodes, and a barcode
both know is left for the reader to choose. A letter O typed in a barcode's second or
third place or among its last ten digits, where Evri's barcodes carry digits, reads as the zero
when the last digit fails as typed and matches with the zero. A 1 typed for the letter I of the
service code `IAA` reads as that letter on the same condition.

## Retrieval

`direct` uses the guest tracking API of the official
[Android consumer app](https://play.google.com/store/apps/details?id=com.hermes.hercules)
over plain HTTP. `GET tracking.platform-apis.evri.com/v1/parcels/reference/{barcode}`
resolves the barcode to a parcel URN, and `GET /v1/parcels/?uniqueIds={urn}`
returns its history. Both carry the app's guest key in the `apiKey` header,
without an account, postcode or WAF token. The URN names the parcel's id, the
barcode and the day that barcode was issued, and binds the history: a
relabelled parcel, such as a customer return whose label replaces the code its
request issued, lists only its new barcode.

The app receives that key from Firebase Remote Config, under
`enterprise_tracking_api_key_android_string`. It is the same for every install
and is included in the adapter.

`trawl` recovers refused or unreachable guest API requests through the configured
browser service. It opens the official tracking deep link in a fresh context,
observes the whole-barcode customer search and the history request before
navigation, and reads their decoded responses. The search identifiers, one
lookup-day URN and the returned history must agree. Verification, rotating keys
and cookies stay in the page; the service returns selected tracking fields.
Intermediate refusals and later retries remain ordered, including rate limits
and unfinished requests.
Short budgets keep the direct allowance when no service window fits. A service
response reserve that cannot fit still leaves local browser recovery available.

`browser` uses a fresh local Chromium through `TRACKING_CHROMIUM_PATH` when the
guest API is refused or unreachable. The official page's AWS WAF SDK obtains its
token and rotating API keys from `/protected/keys.json`. The customer search at
`api.evri.com/customer-tracking/v1/search/{barcode}` supplies parcel
identifiers, the application constructs a lookup-day URN and reads the same
history service. Those keys and tokens remain inside the browser.

Both browser paths read the same history as the guest API. When the guest API
answers without confirming a parcel, neither browser path runs. Histories with
more than the event limit remain partial so enabled providers can complete them.

Recognition sends the guest API's reference lookup alone and never opens the
page. A barcode it resolves is known. No parcel, a barcode the service rejects
for its last digit, and a parcel it redirects to Evri International are
unknown; several parcels under one barcode stay inconclusive. An all-digit
barcode is suggested only when its last digit is its GS1 check digit, as on
every archived one; other carriers' sixteen digits pass the same check, so it is
never chosen. The guest API's CDN refuses every all-digit reference with its own
403 page, so recognition never asks about one, and tracking one goes straight to
the browser paths.

The browser's automation flag and installed-version User-Agent are configured
for this carrier because the protected key request rejects the default
automated launch. The context is closed after each lookup and shares the
caller's deadline and cancellation signal.

## Notes

- The reference or search must identify one Evri parcel with the requested
  barcode. A reference that sends the parcel to Evri International's tracker
  under the same barcode fails without history and names that service as
  `deliveryCarrier`, so the host asks [evri](../evri/README.md) for its scans
  (`noHistoryHandoff`). Other redirects, and the page's, stay inconclusive and
  are never followed.
- A reference the guest API rejects is inconclusive. One that holds no parcel
  is inconclusive as `portal_not_found`, the carrier not knowing the barcode
  yet, rather than as an unconfirmed parcel: Evri lists a label only once it is
  scanned and drops old parcels, so an empty answer does not establish that
  none existed.
- Both the history barcode and URN must match. Progress rails and estimates
  do not become scans; only dated tracking events establish activity.
- The event's rail code sets its stage. A few tracking points refine it: a
  drop-off or collection is the acceptance, the round to a ParcelShop or locker is
  out for delivery and a failed courier visit is a failed attempt. The processing of a return and its journey back are an exception
  on a parcel sent back to its sender and in transit on a customer's own return
  (`returnParcel`). Evri sets the same mark on a parcel its sender asked back
  (`RETURN_SENDER_REQUESTED`, `STOP_AND_RETURN`): its way back is an exception from
  that request on. Rail `A` is the retailer having the parcel back, returned. Unknown rail codes remain unstaged. A scan's `provider_code` keeps
  its rail and its tracking point, as `rail/point` (`4_SHOP/ARRIVED_PARCELSHOP`).
  The app's review (`statusMap`) stages a scan by that code as the adapter does
  and leaves a scan on an unknown rail open. A scan stored with its tracking
  point alone, or without a code, is staged only by the `Delivered` wording.
  The code is not part of a stored scan's identity, which the app keys on its
  time, place and wording.
- Evri files some notices on a `6_INFO` rail, among them delay notices it also
  gives on the parcel's own rail. A day without a delivery, the parcel going
  out again the next working day, is in transit, but a courier's visit that did
  not deliver (`NOT_DELIVERED_`, or `REDELIVER_WORKDAY_COURIER` after a delivery
  window) is a failed attempt, as on the courier rail.
  A collection the courier missed (`RECOLLECT_WORKDAY`) leaves the parcel with
  the sender, as on the collection rails. A fraud flag on the record is
  no scan and is left out, unless nothing else is listed: it is `pending` then.
  Other points on that rail remain unstaged.
- A parcel sent to a ParcelShop or locker waits on the `4_SHOP` or
  `4_LOCKER` rail, which evri.com's tracking page reads as awaiting
  collection, so it is ready for pickup until the `5_SHOP` collection, which
  is its delivery. Points on these rails do not refine them: a ParcelShop
  arrival there is the parcel reaching its recipient's shop, not a drop-off.
  The collection's expiry day is the pickup deadline while the parcel waits.
- Anyone's reply says only `ParcelShop` of the shop where a parcel waits. With a
  postcode, the adapter asks for it as the page does, once the history is read
  and only while the parcel waits: `GET /v1/parcels/?uniqueIds={urn}&postcode={postcode}`.
  A wrong postcode gets the reply anyone gets, `REDACTED`. The delivery postcode,
  the recipient's and not the shop's, gets the parcel's own, `FULL`, with the
  shop's id, or the whole shop for a parcel moved there on its way.
- The finder, `GET api.hermesworld.co.uk/enterprise-parcelshop-api/v1/parcelshop/{id}`,
  takes the same guest key and gives the shop's name, address and hours
  (`pickup_hours`). A day its `businessHours` leave out is unknown, not closed. A shop and a locker with one
  name and address show none. It answers 204
  for a shop it no longer lists, and the parcel's name for it (`parcelShopName`)
  stands in.
- `PostcodePoints` keeps the point and the refused postcodes in memory, so that
  polling asks neither again. When these reads fail, the history stays whole,
  without the point. A refused postcode is told with `dpd_postcode_verified: false`.
- On the delivery day a courier scan carries the window it announces. The
  window of the scan that sets the stage becomes the estimate on the British
  clock, a slot within one day or its days across several; a later scan
  replaces or withdraws it. A delivery's time is `delivered_at`.
- `sender_name` is the account Evri names as the sender, only when Evri
  marks the parcel as neither consumer-to-consumer nor a customer return.
- `service_name` is the delivery service Evri gives the parcel
  (`service.serviceType`), such as next-day or two-day delivery.
- Unresolved clocks stay in `provider_time_text`; sorting requires every
  event clock to resolve.
- A delivery keeps Evri's own words, which can name the person or the safe place; a name after
  "signed for by" or "collected by" in them is `signed_by`. The recipient's name and address become
  `receiver_name` and `receiver_address` when the feed gives them, except on a customer return, whose
  recipient is the retailer. The place its tracking point
  names, such as a porch, a shed or the neighbour, is `delivery_note`.
- The courier the feed names is `courier_name`; it gives no telephone. Photos, ratings, staff numbers,
  GPS and ownership credentials are discarded.

## Limitations

Calling-card numbers, postcode-gated ownership details and locations are not
projected.

The ParcelShop or locker needs the delivery postcode, and the guest API's own
history: a parcel read through the page, as every all-digit barcode is, gets none.

Evri announces no estimate before the delivery day. A refused key, WAF rejection or
empty history does not establish parcel absence. The adapter does not fetch a
rotated key from Remote Config. The deployed browser's network and build still
affect the page step.

The current official flow was compared with the
[MIT parcelcli implementation](https://github.com/cavit99/parcelcli/tree/48bdc78497da3dd5d5fd82aefe8a0f8a99b44650/internal/carriers/evri).
This adapter validates structured identity and history rather than rendered
text markers.

## Testing

Set `EVRI_UK_TRACKING_NUMBER` outside the repository, then run
`npm run test:carriers:live -- carriers/evri-uk`. `EVRI_UK_POSTCODE`, its
delivery postcode, checks the shop of a parcel waiting at one. With
`TRACKING_CHROMIUM_PATH` set, the page step is compared with the guest API on
the same parcel. Set
`FLARESOLVERR_URL` outside the repository to exercise configured TRAWL recovery.
