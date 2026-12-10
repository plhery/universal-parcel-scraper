# LiteMF

LiteMF parcels use enabled universal providers. There is no dedicated adapter.

LiteMF is a parcel-forwarding and shopping service that receives orders at its warehouses in the United States, Europe, the UAE and China and delivers them in Russia, with its own pickup points. ParcelsApp lists it as LifeMF, with its site, litemf.com.

## Numbers

Its parcel numbers are LP and seven digits, as its tracking box's placeholder and the review cards on its about page show, so there is no rule.

## Why there is no adapter

Its tracker at `/ru/tracking?tracking_number=` renders the parcel's history in the page, as `li.checkpoint` items with a date, a description and a place, to a plain GET. The same page shows the recipient's first name, the pickup point's street address and a masked phone number, so no adapter reads it.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
