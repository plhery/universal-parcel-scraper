# LJX Express

LJX Express (零界限国际物流), run by Yiwu Lingjiexian Cloud Warehouse Technology in Zhejiang,
ships small parcels for online sellers from China to the United States, including Temu's Y2
line, and runs print-on-demand and a cloud warehouse. Its site is ljxex.com.

## How it works

1. `direct`: one `POST https://api.ljxex.com/logistics/customer/open/track` with `{"waybillNos": […]}` holding the
   number, as the site's tracking page sends it, with no cookie, token or CAPTCHA.
2. `retry`: one more request when the first fails to reach the service or hangs. The first gets half of the budget.

## Notes

- The service answers every number it is asked with an entry naming it. The page files each entry under a tab by its
  `trackingStatus`; 20 is the tab of numbers it cannot find. An entry with status 20, no rows and no countries is the
  only not found. An entry for another number, or a reply that is not a success, is inconclusive.
- The page draws each row's time and wording, and the entry's origin and destination countries. The adapter reads the
  rows and the destination. The tabs past transit (waiting for collection, delivered, not delivered, may be in
  trouble) settle the parcel's stage; otherwise the rows set it by the shared wording rules, and the in-transit tab
  stands when none has one. `statuses.json` lists the tabs.
- The page shows times as written. A time with an offset is an instant; one without keeps its wall clock in
  `local_time`.

## Limitations

- No live sample is known: the found reply is synthetic, in the layout the page's script draws. The live check covers
  the route and its not-found answer.
- Rows carry no place, and a row without a time is left out. No delivery estimate, weight or delivery carrier.

## Numbers

No public page shows one of its numbers or states their layout, so there is no rule and detection never offers the
carrier: parcels reach it by an explicit carrier or a universal provider's carrier name. The adapter takes 5 to 40
letters, digits and hyphens with a digit.

## Links

The tracker looks numbers up in place, so no address names one.

## Testing

Set `LJX_EXPRESS_TRACKING_NUMBER` outside the repository for a found parcel and run
`npm run test:carriers:live -- carriers/ljx-express`. The not-found check asks an invented number, or
`LJX_EXPRESS_UNKNOWN_NUMBER` when set.
