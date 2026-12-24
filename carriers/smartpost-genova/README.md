# Smartpost Genova

Smartpost Genova items are tracked on Post Office Manager, the tracker its site links.

Smartpost Genova S.r.l. is a private post in Genoa for printing, enveloping and tracked delivery of
mail. It is on the Italian Ministry of Enterprises' register of postal operators.

## Numbers

Each envelope carries its own barcode, whose layout no public page shows, so there is no rule. The
adapter takes 6 to 40 letters, digits and hyphens, with a digit.

## How it works

Its site sends recipients to Post Office Manager by DFSystems, a tracker shared by several operators,
each under its own `domain` value. The tracking page posts the barcode as `search` with
`domain=smartpostgenova` and frames a tracking module whose script asks
`ibrida.postofficemanager.it/hybrid/modules/tracking/search_ajax.php` for it, with `public=0`, without a
session or CAPTCHA. The adapter posts the same form and reads the steps' times, wording and sites. A
lookup that fails to reach the tracker or hangs gets one more try.

- No results, with the operator's settings read, is not found. The tracker answers a tenant it does
  not read, or an empty search, with the same empty list and its default settings, which come back as
  numbers rather than text: that answer is inconclusive.
- A mailing listed without a dated step has no history yet.
- HTTP 429 is a rate limit, and another HTTP answer an unavailable tracker.

## Notes

- The adapter asks Smartpost's tenant only; the other operators' tenants are other carriers.
- A step of phase 4 is a delivery and one of phase 5 a delivery that did not happen, as the
  module's script tags them; the step's wording can name the second more precisely, as a return or an
  unknown recipient. The shared wording rules stage the other phases.
- The script skips a step dated 1970-01-01 01:00:00, the system's empty date; the adapter does too.
- A step's time has no zone and is kept as a wall clock, as the page shows it.
- The first result names the site that produced the mailing and carries the coordinates the page maps
  for a delivery; neither is read. The page writes each step's note under it; the delivery's is kept,
  as it can say who took the item, and the others are not.
- For a judicial act, the reply also names its notice of deposit or notification (CAD or CAN) and
  their barcodes, which are other items; the adapter does not follow them.
- The reply does not repeat the barcode, so it cannot be checked against it.
- No public barcode is known, so the found reply is synthetic, in the layout the module's script reads,
  and no rule offers Smartpost Genova.

## Links

The tracking page takes the barcode only from its form. The module it frames opens one item from its
address, `search.php?search=<barcode>&domain=smartpostgenova`; the catalog does not link it.

## Testing

Set `SMARTPOST_GENOVA_TRACKING_NUMBER` outside the repository for a found item and run
`npm run test:carriers:live -- carriers/smartpost-genova`. The not-found check asks an invented
barcode, or `SMARTPOST_GENOVA_UNKNOWN_NUMBER` when set.
