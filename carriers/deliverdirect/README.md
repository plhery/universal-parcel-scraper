# DeliverDirect

DeliverDirect is Delta Cargo's e-commerce delivery service in the United States, built with SmartKargo. Its parcels
travel under an air waybill of the prefix `XDL` and 8 to 11 digits, which its pages print with a hyphen after the
prefix. Its site is deliverdirect.com.

The tracking page is SmartKargo's EcomTracking portal, which Kart2Door and deliver-e run on their own hosts. Its reader,
[`ecomtracking.ts`](ecomtracking.ts), and its status map serve all three.

## How it works

1. `direct`: one `GET https://www.deliverdirect.com/EcomTracking?axb={air waybill}`, the page the site's tracking form
   opens, with no cookie or token. The first try gets half of the budget.
2. `retry`: one more request when the first fails to reach the page or hangs.

## Whose parcel

Every host reads one SmartKargo backend and answers any firm's air waybills, so the host does not say whose parcel
it is; the prefix does. A shared backend answering a number does not make it the asking firm's parcel, so each
firm's adapter refuses a prefix known to be another firm's before any request, as invalid input with the reason
`other_carrier`, the way [DHL eCommerce Poland](../dhl-ecommerce-pl/README.md) refuses Allegro Delivery's numbers.
`XDL` is the one known: SmartKargo's specification gives it for DeliverDirect's waybills, and Kart2Door's own
tracking form sends `XDL` numbers to Delta's tracker. Kart2Door and deliver-e refuse it; DeliverDirect takes it,
and takes a prefix no firm is known to own, since nothing then names another carrier.

## Notes

- A found page has a tab whose label is the air waybill, and the tab must name the one asked, hyphen and case aside.
- A waybill the backend holds nothing under gets the "No tracking records" notice and a request to review the
  number. That page does not repeat the number, so not found rests on the request the reader made, which follows no
  redirect. The notice without that request (a search without a number), a page naming another waybill, an error or
  block page, or any page with neither a result nor the notice is a failure, never a missing parcel.
- The table gives each event its code, wording and station. A station is an airport code, alone or with a number
  (`ATL72`), and its airport is read as the location, which also gives the clock its zone. Times are the station's wall
  clock without an offset.
- The table writes the date day first and the graphic list writes it month first, under a label that names the month.
  Each table clock must be one of the list's, which catches a page whose day order has changed.
- The flight column is left out. It repeats the booked leg on rows before the parcel flies, and no event field holds it.
- The pick-up's wording holds the estimated delivery day, month first. It is told while the parcel is on its way and no
  later scan has passed it.
- When a page has no table, as Kart2Door's has not, the list is read. Only its newest item names a code, so the other
  items are staged by their wording.

## Limitations

- No proof of delivery, which sits behind a postcode check, and no weight, which the table writes without a unit.

## Numbers

There is no detection rule. SmartKargo's specification gives `XDL` and 8 to 11 digits, but with nine digits that is the
shape Purolator's and TNT Australia's rules offer, so the shape is a declared gap. Parcels reach the carrier through a
tracking link, or when the user or a universal provider names it.

## Links

Links open by `axb` or `awbNumber` on `/EcomTracking`, or on `/tracking`, which redirects there. A link that also
carries `awbPrefix` is the site's page for an airline air waybill, not this tracker, and names no carrier.

## Testing

`npm run test:carriers:live -- carriers/deliverdirect` tracks the public sample in `numbers.json`, or
`DELIVERDIRECT_TRACKING_NUMBER`, and an invented waybill, or `DELIVERDIRECT_UNKNOWN_NUMBER`, for the not-found answer.
