# DHL eCommerce Netherlands

DHL's parcel network in the Netherlands and Belgium, formerly DHL Parcel
Benelux, through the gateway behind its tracking page. German DHL Paket is
[dhl](../dhl/README.md) and the Americas network is
[dhl-ecommerce](../dhl-ecommerce/README.md).

## How it works

1. `direct`: `GET api-gw.dhlparcel.nl/track-trace?key=…`, the request
   `my.dhlecommerce.nl` makes for a parcel opened without a postcode. It returns
   the shipment with an oldest-first event feed. An unknown key is a 404 with a
   fixed sentence, which is the only answer read as a missing parcel. A parcel
   that waits at a pickup point, or was collected there, is asked a second time
   with the delivery postcode when there is one.

## Notes

- DHL's notification emails link to `my.dhlecommerce.nl/go-track-trace` or its
  `.be` twin with the number as `tc`, or as `pid` in
  [earlier emails](https://web.archive.org/cdx/search/cdx?url=my.dhlecommerce.nl/go-track-trace&matchType=prefix&limit=5);
  the page redirects to `/home/tracktrace/<number>`, and both links name this carrier.
- The key is sent without a postcode for the history. The gateway then leaves
  out the recipient, the address, the signature and the ServicePoint, so there
  is nothing personal to discard and no place on a scan.
- The gateway names the ServicePoint or parcel locker, with its address, only to
  a key that ends in `+` and the delivery postcode (`lastKnownDestination`, or
  `destination`, of type `PARCEL_SHOP` or `PARCEL_STATION`). From that reply only
  the point is read. A wrong postcode gets the answer of an unknown key: the
  history stands, without the point and with `dpd_postcode_verified: false`.
- DHL's links can hold the postcode, as `pc` in `go-track-trace` and after the
  number in `/home/tracktrace/`. A pasted link gives it.
- Events carry a status code and a category, no text. The wording is the
  English translation the tracking page loads, kept in
  [statuses.json](statuses.json) with the stage of each code. It is stored
  rather than fetched so a scan reads the same on every lookup.
- A code missing from that list takes the stage of its category. The page
  files clearance and courier scans in categories that also hold sorting scans
  and next-day plans, so those two categories only mean movement.
- The parcel app's review (`statusMap`) reads the code, or a copy's wording
  through that list. A code missing from the list stays open there, since the
  stored scan does not keep its category.
- A parcel relabelled for its return goes on under the return label. The reply lists it as a
  second shipment, a return (`RETOUR`) created at the second of the relabelling scan, and that
  match alone binds it to the parcel. Its scans are the way back and its delivery is the parcel
  returned; the new label's announcement is left out.
- A delivery or a return to the sender stays the current stage when a notice
  follows it. The notice of the delivery's hours moves no parcel that the courier
  has or has left at a pickup point.
- A ServicePoint notice that failed to reach the recipient still means the
  parcel waits there, as the notice that was sent does. "Handed over to the
  courier" is the depot's hand-over for the delivery round, just before it
  goes out, so it reads as out for delivery.
- A scan can carry a planned window or a single expected moment, both with
  offsets. The newest one is the estimate; a scan with both counts as its
  window, as on the tracking page. A delivery, a parcel waiting at a
  ServicePoint, a wrong sorting, which DHL calls a delay, or a scan after its
  end clears it.
- The feed repeats a scan it received from two systems; one is kept. A gateway records one
  departure several times within minutes, on two networks; the shared reading keeps the first.
- The gateway also follows parcels of DHL's European road network that enter
  the Benelux, including German `JJD` numbers, and DHL Paket's international
  `C…DE` parcels it delivers in the Netherlands, from the pre-advice on, with
  the delivery round and its window. Detection leaves those with DHL Paket, whose
  parcels to the Netherlands are proposed to this network as their delivery partner
  from the announcement on; the adapter also accepts them when the carrier is named.
- `JJD000090` and fourteen to sixteen digits are plates this network issues
  itself. DHL Paket's tracker holds no record of them and sends the reader to
  DHL's global tracking, which names DHL eCommerce, so detection selects this
  carrier. The gateway shows them on its own `ECOMMERCE` network alone, and a
  plate from abroad with the leg of the network that issued it, such as
  `CDEx` for DHL Paket's or `IBERIA`.
- An `MDP` code is `MDP` and eight characters from the digits 1 to 9 and the
  letters `DEGKLMNPQRVWXYZ`. The gateway holds the parcel under the code, with
  its pre-advice on the `MDP` network and its scans on `ECOMMERCE`, and no
  other carrier's rule takes the shape, so detection selects this carrier.
  The adapter takes any eight letters and digits after `MDP` when the carrier
  is named.
- It also answers a shipper's SSCC (`00` and eighteen digits with a valid GS1
  check digit), seen on public tracking pages. A valid SSCC names no carrier,
  so detection never offers DHL eCommerce Netherlands for one; the adapter
  accepts it when the carrier is named. DHL Paket's own SSCCs, the ones
  detection selects DHL Paket for, stay with DHL Paket.
- PostNL prints `3S` barcodes too, nearly all with a four-letter customer code.
  DHL's usually carry three letters: three letters and eight to ten digits
  select DHL, and other two- and three-letter codes only suggest it. For
  two-letter codes, which PostNL also uses, recognition asks DHL alone, as
  PostNL's tracker cannot confirm them.

## Limitations

- Scans have no location.
- Without the delivery postcode, no request or page of DHL's names the pickup point.
- A DHL `3S` barcode with a four-letter customer code is detected as PostNL,
  except those of [B2C Europe](../maersk-ecommerce/README.md), `3SABCM` and
  nine digits; the adapter reads the others when the carrier is named. A few PostNL barcodes have
  three letters and are detected as DHL.
- An `MDP` code can come without a digit. Eleven letters are no tracking
  number, so such a code is not looked up.

## Testing

`npm run test:carriers:live -- carriers/dhl-ecommerce-nl` checks that a
synthetic number gets a clean not-found. Set
`DHL_ECOMMERCE_NL_TRACKING_NUMBER` outside the repository to read a real parcel.
