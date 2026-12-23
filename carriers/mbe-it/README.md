# MBE Italy

Mail Boxes Etc. Italia runs the franchise network's shipping, packing and printing centres in Italy, where the
network began. Its centres ship with partner couriers, such as BRT and UPS, under MBE's own tracking code: IT, the
centre's four digits, then two and ten letters or digits, written with two hyphens. A package of the shipment adds
its two digits.

## How it works

1. `direct`: one `GET https://api.mbehub.it/tracking?trackingNumber={code}&countryId=IT`, the MBE network hub's
   tracking service, which MBE Croatia's tracker calls from the browser.
2. `retry`: one more request when the first fails to reach the hub or hangs.

## Notes

- mbe.it's own tracker refuses plain HTTP clients; the hub answers them and gives the courier's own number, which
  the page does not.
- The hub finds a code only with its hyphens and in capitals, so the adapter writes them back.
- The reply lists the shipment's packages. A code for the whole shipment reads its first package; a package's code
  reads that package.
- The hub finds a package by the courier's own number too. The reply then lists every package of its shipment, and
  the adapter reads the one that carries the number.
- The courier is named, with its number, when its rules allow the number and the hub gives its name in full, or when
  they claim the number whole at high confidence and the hub's name starts with its own. BRT's eighteen-digit label
  number is no number BRT's rules claim.
- Some couriers come with their scans, newest first: the courier's wording, its town and the hub's own code, which
  files every scan between collection and delivery as in transit. Others, BRT among them, come with their current
  status and its clock only, kept as one scan.
- The hub writes a scan's clock with a Z, but the hours are the courier's wall clock, as MBE's own pages show them
  unchanged, so each scan keeps it as `local_time`. SEUR's scans are the exception: the hub turns SEUR's Spanish clock
  into UTC, an hour before SEUR's own tracker in winter, so they have a `time`.
- The hub answers a code from any MBE country whatever country it is sent with; the adapter takes Italian codes
  only. [MBE Croatia](../mbe-hr/README.md) reads the same hub.
- A code the hub holds nothing under is answered with HTTP 404 and "Tracking number not found".
- The code's last ten characters are a counter padded with zeros, in Spain and in Italy alike. The rule asks for
  four of those zeros, so another reference that opens on IT is not taken for a code.

## Limitations

- No delivery estimate, weight or recipient.
- A shipment's other packages are not read under its code.
- Only the wordings seen so far are mapped; others are staged by the shared wording rules, else by the hub's code.

## Testing

`npm run test:carriers:live -- carriers/mbe-it`, with `MBE_IT_TRACKING_NUMBER` and optionally
`MBE_IT_UNKNOWN_NUMBER` set outside the repository to use other codes.
