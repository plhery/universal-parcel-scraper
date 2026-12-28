# YWE

YWE is YanwenExpress, a US last-mile network for parcels flown in from China, whose site is
yanwenexpress.com. Universal providers name it YWE. The adapter reads the tracker's own lookup
for numbers of YWE and fourteen digits.

## How it works

1. `direct`: the tracking page asks `GET https://www.yanwenexpress.com/server?label=<number>`
   without a cookie, key or CAPTCHA, and the adapter sends the same request.
2. `retry`: one more read when the first fails to connect or hangs. The first gets half of the
   budget.

While the newest scan is one the page files under Transit, it asks `POST /data/getDeliveryTime` for the delivery
estimate, and so does the adapter, within the budget left. The history stands without it.

## Notes

- The reply is a list with an entry per number asked. Only the entry whose `expressCode` is the
  whole number asked is read.
- A scan is epoch milliseconds with the hub's `timeZone` offset, so every scan has an instant at
  the offset the tracker states. The page shows the same offset beside each scan.
- Scans are English wording from YWE's US hubs and delivery stations, staged by the wording
  recorded in [statuses.json](statuses.json), whatever hub code, failure reason or drop-off place
  it names, then
  the shared rules. The category the page groups parcels by stages nothing: it files a delivery
  station's receipt under Alert. The scan code becomes `provider_code`.
- A delivery line keeps the name of whoever signed for or received the parcel, and that name
  becomes `signed_by`. The spot it names in brackets is the `delivery_note`, unless the recipient took the parcel in
  person.
- The estimate is a window of six and a half hours, of which the page prints only the days, during the depot's working
  hours. The result gives the same days, in the depot's zone.
- YWE's record of a second tracking number ("Secondary Tracking Number:", a USPS label's barcode in
  the one seen) moves nothing and has no stage. The result does not name that number's carrier: YWE's
  hubs went on moving the parcel after it.
- A hub's receipt of the container and of the parcel is in transit, not an acceptance: every YWE
  parcel is flown in from China, already on its way, and the receipt is its handover from the line
  that flew it in. The lines from China that copy YWE's scans read them through this map
  (`yweRelayedStage`), where YWE's own pickup is a hand-over too.
- A scan's place is its town, state and country. The street lines of a delivery or a failed attempt
  are the recipient's and become `receiver_address`. The proof-of-delivery photos, behind the recipient's ZIP
  code, and the driver's position, which the page asks for separately, are not read.
- A number the tracker has nothing for comes back with its `expressCode` alone, which is no
  history rather than a missing parcel: the tracker answers any number that way. Redirects,
  404s and browser checks are never read as a missing parcel.

## Numbers

Its labels carry YWE and fourteen digits. A lookup on YWE's own tracker, archived by the Wayback
Machine, shows a parcel's US history under such a number, and the tracker still answers it. No
other carrier's rule takes the layout, so `ywe-1` has high confidence. The fourteen digits close with a GS1 check
digit, which the rule asks for. A waybill typed with a letter O among its digits, as for its
leading zeros, is read with the zero, and one with a letter J with the one it stands for: the
tracker knows them with the digits. The public numbers open with four zeros and a one, and one
typed with a zero fewer, YWE and thirteen digits opening with three zeros and a one, is read
with the zero when its check digit holds, which a leading zero does not change. Yanwen's own tracker did not know the
archived number; Yanwen's US last-mile numbers of `YW`, a hub code and twelve digits stay with
[Yanwen](../yanwen/README.md).

## Links

`www.yanwenexpress.com/tracking.html?label=` followed by the number opens a parcel. Such links
also turn up holding Yanwen's `YW` numbers, which YWE's tracker does not take, so the link
names YWE only for its own layout and any other number is detected on its own.

## Testing

Set `YWE_TRACKING_NUMBER` and optionally `YWE_UNKNOWN_NUMBER` outside the repository, then run
`npm run test:carriers:live -- carriers/ywe`.
