# DM Express

DM Express parcels are tracked on its own tracker.

DM Express, registered as DM EXPRESS DELIVERY d.o.o., is a Montenegrin courier for express
deliveries across Montenegro.

## Numbers

Its tracker finds a shipment by its own number or by the shipment's external number. No public page
shows a whole number, so there is no rule. The adapter takes 6 to 40 letters, digits and hyphens,
with a digit.

## How it works

1. `direct`: one GET, as the tracking page at `https://track.dmexpress.me/` sends it, with no key,
   cookie or CAPTCHA: the number as `code` to `https://api.dmexpress.me/api/public/track`.
2. `retry`: one more try when a request fails to reach the tracker or hangs.

The reply holds the shipment and its timeline: the status names it went through, each with its date.

- HTTP 404 with the message "Paket nije pronađen", "parcel not found", is not found. A 404 without it
  is a moved tracker.
- A shipment without dated steps answers its status alone, marked summary only.
- Another HTTP 400 is a refused lookup, which is inconclusive. HTTP 429 is a rate limit, and a
  redirect or another HTTP answer an unavailable tracker.

## Notes

- The shipment's status sets its stage, by the status names the tracking page's script colours. A
  status the script does not name leaves the stage to the timeline.
- A date without an offset is kept as a wall clock, as the page shows it.
- A shipment found by its external number gives DM Express's own number as the canonical number.
- The sender's name and the recipient's name, address and town are read. Phones, the sender's town,
  the pickup date and the vehicle's position are not. What the delivery date means before a delivery
  is not proven, so a parcel on its way only names it in `unread_estimates`.
- No public number is known, so the found reply is synthetic, in the layout the tracking page's
  script reads, and no rule offers DM Express.

## Links

`https://track.dmexpress.me/track?code={trackingNumber}` opens the tracker on the number. A
pasted `track.dmexpress.me` link with a `code` names DM Express.

## Testing

Set `DM_EXPRESS_ME_TRACKING_NUMBER` outside the repository for a found shipment and run
`npm run test:carriers:live -- carriers/dm-express-me`. The not-found check asks an invented number,
or `DM_EXPRESS_ME_UNKNOWN_NUMBER` when set.
