# DPD UK

DPD's United Kingdom public parcel history, using fourteen-digit parcel numbers,
their last ten digits, or ten-digit parcel numbers.
Switzerland, Germany and France have separate carrier ids.

## How it works

The official page calls `apis.track.dpd.co.uk/v1/reference` with an empty
postcode to obtain a parcel handle, then reads `/parcels/{handle}` and
`/parcels/{handle}/parcelevents`. These public reads need no account, cookie or
CAPTCHA token. The adapter validates the parcel number in both lookup replies
before reading history under the returned handle.

The API sometimes refuses a read with HTTP 401 or 403 while it answers others.
A refusal names the read it stopped and DPD UK's notice, or an HTML page in its
place. With a browser service configured, the `trawl` step then opens the public
tracker for the whole number and keeps the page's own three reads, through
[a TRAWL helper](../../trawl/dpd-uk-browser.mjs): the browser decodes their
compressed replies and the page reads detail and events one after the other,
which TRAWL's stock capture does not keep. The page opens the parcel only after
an invisible reCAPTCHA, which can turn into an image challenge, and uses its
token only for a postcode login, so the helper opens the page's parcel route for
the issued code itself. The adapter checks those replies as over HTTP. A 429 from the API blocks the address for up to an hour and the
browser service shares it, so a rate limit opens no browser. Recognition stays
on HTTP.

## Notes

- A number typed with the label's check character is looked up by its
  fourteen digits, as in [dpd](../dpd/README.md). The replies print that
  character too, a digit or a letter.
- The ten digits after a parcel number's four-digit prefix find the parcel too.
  The reference lookup resolves them, and the adapter keeps only the parcel whose
  number ends in them; several such parcels leave the answer inconclusive.
- Some parcels have a ten-digit number, which is also their consignment number.
  The replies print it in groups of four, three and three with no check
  character, and the adapter keeps the parcel whose whole number it is.
  Many carriers print a bare run of ten digits, so detection offers DPD UK for
  it at low confidence and recognition asks DPD UK about it only for a lookup
  from Great Britain, where readers' ten-digit DPD UK parcels come from; a
  universal provider's carrier hint can name it from elsewhere.
- Each scan row names who recorded it: the DPD network, a partner network abroad
  or the sender. Only a partner's row that names its town or country gives a location.
- The sender is the account that booked the parcel, under the name the page
  shows. A parcel its sender hands in at a Pickup shop, which its order record
  or its drop-off shows, names none: the account did not send it, and on a
  return or donation label it is the recipient. The result then holds
  `sender_name: null`, so a name an earlier check gave is dropped. Such a
  parcel on its way "back to the sender" before any depot scan is on its way to
  that account, so it reads as in transit rather than as a return.
- The scan saying DPD has the parcel on its way to the depot is the driver's
  collection from the sender, so it reads as the acceptance. After a drop-off
  at a Pickup shop it is the collection from the shop, in transit. The current
  summary restates the newest scan with its time and takes that scan's stage,
  so the two never read the same words differently. Its bare "In transit", shown
  from the shipping day while the newest scan is still the order record saying
  DPD has not received the parcel, leaves that record's stage and words until
  the collection, which comes hours later.
- An order record filed after DPD has the parcel, as during its round, moves nothing: the parcel
  keeps the stage it had.
- A cancellation by the sender is an exception, and a missed round, which names
  the day of the next, a failed attempt.
- Delivery notices, such as the day the recipient asked for, move nothing: the
  parcel keeps the stage of the newest scan before them. The requested day is
  the expected delivery until a round, a collection, a return or a cancellation
  overtakes it; the hour the notice can add is left out.
- The parcel's estimate stands in its scans' words. A round says the parcel
  comes "today between 10:14 and 11:14": the slot, on the scan's day, is the
  expected delivery, then the day alone once the notice drops the hour. A missed
  round names the day of the next one, without its year. A later notice of a
  delay, of another day it does not name or of a Pickup shop ends the estimate.
  Where the scans give no day, `estimatedDeliveryDate` does: DPD's page shows it
  with a delay in the area. After a failed round, another chosen day or a Pickup
  shop it may still hold the day before, so it is not read. The page can give a number of days instead, which
  names no day and is only reported as an unread estimate.
- A partner network abroad, as DPD France, words its own rows. Its Pickup point
  having the parcel, and the messages that it is ready there, read as ready for
  pickup. Its "The parcel has been collected" after that is the recipient's
  collection, the delivery; its words alone name no one, so elsewhere it keeps
  no stage.
- Scans keep DPD UK's sentence, with the driver or the person who took the parcel
  when it names them; a name after "signed for by" is `signed_by`, and the driver's is
  `courier_name` until the parcel moves on. The page's summary names the driver, the shop
  and the hour while the parcel is on its round. The map and the
  identity policy read the sentence without the names. The round's notice gives
  the hour of the delivery, then drops it once the round is over. A depot scan
  is reworded as the parcel moves on: it has arrived at the depot, then is there
  ready for delivery, then is at the depot. The parcel app's identity policy
  keeps one row for each such scan, and for a scan stored without the names.
- Fourteen digits is also the shape of other DPD networks and carriers.
  Detection suggests DPD UK first for numbers starting with 1550, the range
  its tracking pages show most, or 1597, the start a British retailer's courier
  help gives for DPD numbers.
- Recognition makes the same lookup. DPD's group tracker and other DPD networks
  also know a British parcel, sometimes only as an order, so recognition asks
  DPD UK first for those ranges or a British country hint, and files the parcel
  under it when they all know it. Other fourteen digits looked up from another
  country, or from none, are other networks' parcels: the rules for them keep DPD
  UK to lookups from Britain (`servedCountryLookupsOnly`), so elsewhere it is asked
  about them only when a provider names it, and its rate limit is not spent on them.
- Scan times carry no offset. Scans recorded by `DPD` are on UK time: DPD's
  group tracking service gives the same scans, at the same wall clocks, with
  London's offset. The sender's data record, under the account's display name
  or `Sender`, comes from the same UK system, as do the rows of `DPD Local` and
  a Pickup shop's drop-off. All are dated on `Europe/London`; a time the clocks skip in spring keeps its wall clock, and
  a repeated autumn time reads as its first occurrence.
- A DPD network abroad that the row names with its country ("Dpd (schweiz) Ag")
  records on that country's wall clock: DPD's group service gives the same
  scans with that country's offset. Such a row is read on the country's clock
  when it keeps one, beside its wall clock. The scans of a partner company beside
  it, as the customs broker's before the network has the parcel, are on that clock too.
- A parcel that goes on with another DPD network can name it and the parcel's number
  there. They are read only when the reply's link to that network's tracker carries the
  number, as DPD Ireland's does: the parcel is then handed to
  [DPD Ireland](../dpd-ie/README.md) under its consignment number.
- The consignment's number is `shipment_number`.
- Some partners abroad are named by place: a country alone ("Saudi Arabia"), or
  the depot town, as Chronopost's in France and Portugal. The place becomes the
  scan's `location`, and the scan is on the clock there: Chronopost gives the
  same scans at the same wall clocks. A company's name, or a town elsewhere that
  can be one, says no place, so its scans keep their wall clocks in
  `local_time`. The last update is the newest scan's instant when it has one,
  else its wall clock.
- History stays in the page's newest-first order. Exact repeated scans are
  collapsed, and only a nonempty history produces a successful result.
- The detail's `consumer` becomes `receiver_name` and `receiver_address`, except on a
  parcel its sender hands in, where it can be either side. Parcel handles and recipient
  details remain outside errors.

## Limitations

Order and collection references that require a postcode are outside this
adapter's scope. DPD gives a parcel number to a new parcel within months, and
the lookup then reads the newer parcel. Delivery options and proof of delivery behind the postcode
form are not queried, nor is the Pickup shop a parcel waits in: the page names it from
`parcel.pickupLocationCode` and `/pickupLocations/{code}`, only after that form, which also takes a reCAPTCHA
token. A generic HTTP 404 does not establish parcel absence;
only the reference service's explicit unknown-reference response does.

The [UK Android app](https://play.google.com/store/apps/details?id=com.dpd.yourdpd)
uses a separate consumer API at `https://apis.consumers.dpdgroup.co.uk`.
Its client supplies a Firebase bearer token and `dpdSession` header; saved-parcel
history uses `consumers/{consumerId}/parcels/{parcelCode}/events`. Manual
tracking resolves a number through `parcels/{number}/types/parcelOrCon` before
reading `parcels/{parcelCode}`. This account/session flow provides no simpler
replacement for the public tracking reads above.

## Testing

```sh
DPD_UK_TRACKING_NUMBER=... DPD_UK_UNKNOWN_NUMBER=... npm run test:carriers:live -- carriers/dpd-uk
```

With `FLARESOLVERR_URL` set to a TRAWL built from [trawl](../../trawl), the
live test also reads the tracking number through the browser after refusing the
direct reads.
