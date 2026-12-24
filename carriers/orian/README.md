# Orian

Tracks Orian Express (OEX) e-commerce parcels by house number through the service behind
Orian's e-commerce tracker.

Orian is an Israeli logistics group. Its Orian Express arm flies e-commerce parcels to Israel,
clears them through customs and delivers them with Orian's own couriers, lockers and pickup
points. Another arm delivers parcels within Israel. Orian's international freight forwarding has
a separate tracker and is not covered.

## Retrieval

One lookup makes the two GETs the tracker page's script makes, on
`tracking-ecom.orian.com/api/CargoTrackingSearch`, with no session, cookie or account:

1. `GetShipments?&Tenant=126&SearchKey={key}&CaptchaCode=&CaptchaKey=` searches the reference,
   with the parameters in the page's order and the tenant the site's branding bootstrap
   resolves. The reply lists shipments by house and customer references together, so the
   adapter follows only the shipment whose `House` or `CustomerReference` is the whole number
   asked. Only other shipments, or several, are indeterminate.
2. `GetShipment/?SecurityKey={key}&tenant=126` opens that shipment by the key the search gave.
   Its shipment must carry the number too.

An empty search without a CAPTCHA is not found. A search that asks for the tracker's image
CAPTCHA is a challenge; the adapter does not solve it. A block page is a challenge, a reply of
another shape a schema failure, and a 404 or a redirect a transport failure; other HTTP errors
keep the shared transport's kinds. A shipment without a milestone done or an event is no history,
with the reason `listed`. A request that fails to reach Orian is tried once more within the
budget. Recognition makes the same lookup. The reader ([`logitude.ts`](logitude.ts)) serves
e-Cargo's tenant of the same tracker too.

## Scans and clocks

The details list the tenant's milestones, each with its English and Hebrew name, and beside
them the shipment's events. Done milestones with a date and the events become the scans,
newest first, with the milestone's code or the event's type as the provider code. The highest
milestone done by its weight is the current status, unless the newest staged event is further
along, as an early customs release is before the arrival milestone. An event's notes follow its
name in brackets. Most steps are both a milestone and an event of the same minute, the event under
words of its own or a bare "RSG"; the milestone tells them once, unless the event has notes. The
forwarder's customer, which is the shop, is read into `sender_name`, the consignee's name into
`receiver_name`, and the locker's name, address and town into `pickup_point`. The locker's code, the
number of packages and the milestones' generic notes are not read.

The clocks carry no offset. They are Orian's wall clocks in Israel and stay wall clocks.

A milestone's code is the tenant's milestone id, which differs between the tracker's lists, so
its name gives the stage ([`status.ts`](status.ts)). A customs release, early or not, puts the
parcel back in transit. Until delivery, the shipment's delivery estimate, else the delivery
milestone's, gives the expected day. The gross weight is read in kilograms and the destination
port's country as the destination country.

## Numbers

The express tracker shows house numbers as nine digits, a hyphen and one digit, as on an
archived iHerb parcel from New York. Readers type them as ten digits, and the search finds
nothing for the ten digits alone, so the adapter accepts the number with or without its hyphen
and spaces and always sends the hyphenated form. The domestic tracker's twelve-digit delivery
order numbers and barcodes are refused. Both shapes are digit runs that other carriers share,
so no rule claims them. The samples and their sources are in [`numbers.json`](numbers.json).

## Limitations

- The domestic tracker on orian.com takes its delivery order numbers and barcodes only with a
  reCAPTCHA answer; it is not covered.
- The search's image CAPTCHA, when it appears, ends the lookup as a challenge.
- The public tracker finds only shipments created within the last six months, as its page says.
- The [Shlager Android app](https://play.google.com/store/apps/details?id=shlager.il.swipbox.consigneeapp)
  handles locker parcels after registration, and the [official locker site](https://www.shlager.com/)
  requires signing in with the phone used for the purchase; neither is used.

## Links

`tracking-ecom.orian.com/CargoTracking/public-tracking/search?searchKey={number}` opens one
express or e-commerce parcel; the tracking form on orian.com builds that address. A link gives a
ten-digit house number its hyphen, since the page finds it only with it. The domestic
tracker reads `barcode` or `b` on `orian.com/OrianBarcodeTracking/`. The library reads the number
from each.

## Testing

Set `ORIAN_TRACKING_NUMBER` and optionally `ORIAN_UNKNOWN_NUMBER` outside Git, then run:

```sh
npm run test:carriers:live -- carriers/orian
```
