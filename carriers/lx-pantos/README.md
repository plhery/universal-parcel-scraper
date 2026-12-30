# LX Pantos

LX Pantos (LX판토스, formerly 범한판토스) is the LX group's logistics company in Seoul: an international
forwarder and contract logistics firm that also ships cross-border e-commerce parcels into Korea.

## How it works

The adapter does what the e-commerce portal's tracking page does, over plain HTTP and without a
login. It posts the number to `/eCommerce/action/portal.TrackingPopup.retreiveTrackingList`, takes
the shipment the number names, then posts that shipment's house bill, master bill and business type
to `retreiveTrackingListDtl` for its scans.

The search already gives a shipment's newest scan. When that is "Label Created", nothing came before
it, so the adapter reads the parcel from the search alone: the tracker can take the whole deadline to
answer that such a parcel's history is empty. Any other empty history is read as that newest scan too.

The scans carry the wall clock of the country they name, without a zone, so they stay local clocks. Each
gives it twice, and either form is read. The page shows a row that has none without a clock; the adapter
dates it when it is the newest scan, whose clock the search gives, and leaves any other out, since nothing
says that the step has happened.
The search's row adds the recipient's romanized name, the destination country and the Korean courier
that delivers the parcel. That courier and its number are handed on only when the courier's own rules
offer the number.

The tracker's "Destination Out for delivery" is the parcel leaving for that courier, whose own round comes a
day or more later, so it reads as handed over and in transit.

Rows copied from the delivering carrier, UPS for instance, all come under the code `ETC`, so they are read by their
words, which the history alone gives.

## Numbers

The search takes a house bill, the delivering courier's number or a master bill, up to 30 at once.
A master bill names every shipment it consolidates, so it is read only when it names one. Express
house bills start with `P`, the origin country, the year and seven digits. The tracker publishes no
layout, and three letters and nine digits are a shape Purolator and TNT Australia claim too, so
`lx-pantos-1` only suggests LX Pantos beside them, and recognition asks the tracker for these house
bills. It leaves out `PHC`, Post Haste's prefix, which names no country.

## Limitations

- The service answers rapid lookups with HTTP 429; the adapter reports it as a transport failure.
- Each delivery step has a sub-detail with the driver's name and phone number. The adapter does not
  ask for it.
- The freight route on `visibility.lxpantos.com` answered nothing for the ocean house bills in
  `numbers.json`, so ocean shipments remain with the universal providers.

## Links

The e-commerce portal's tracking box opens the tracking page with the number in `quickNo`, and the
page searches on load; the catalog reads the number from `quickNo`.

## Testing

```sh
npx vitest run --config vitest.carriers-live.config.ts carriers/lx-pantos
```

`LX_PANTOS_TRACKING_NUMBER` overrides the public sample.
