# Amalgamated Distribution

Amalgamated Distribution is a Melbourne courier and taxi-truck company delivering across Victoria. Its site is
amaldist.com.au. The adapter reads its public tracking page.

## How it works

1. `direct`: `GET online.amaldist.com.au/track/?item={number}`, without a session or CAPTCHA. The page's table
   repeats the number asked under "Tracking for", which must be the one asked, then lists the scans, oldest
   first, each with a day, a time, the driver's number and a wording. A number with no scan has the heading alone,
   which is read as not found: the page answers any string so.
2. `retry`: the same read once more after a request fails to reach the tracker or hangs. The first attempt gets
   half of the budget.

## Notes

- The tracker is the same courier software as [GO Logistics](../go-logistics-au/README.md)' frame, in its table
  layout, inside the site's WordPress page.
- Scans are dated on Melbourne's clock without an offset.
- The scans carry no code; their wordings are mapped in [statuses.json](statuses.json), and another wording falls
  to the shared wording rules.
- A delivery adds the signatory, who is read, and the signature image after its wording. The image is not read,
  nor the driver's number.
- The site's pages load reCAPTCHA v3 for their contact form, which shows no widget. A bot check is a firewall
  page or a CAPTCHA widget in place of the tracker's table.
- A number used again lists every consignment under it, oldest first. A pickup or booking after a delivery opens
  the next consignment, and only the latest consignment is read.

## Limitations

The tracker keeps scans for years. No public page shows one of its numbers, so the history the parser reads rests
on synthetic pages in the layout the tracker serves, and its wordings other than the delivery's are not mapped.

## Numbers

Its prepaid sticker and consignment numbers are short runs of digits that other carriers print too, so there is no
rule. The adapter takes six to twenty letters and digits, as the tracker does not say which layouts it issues.

## Links

The tracking page opens numbers from its `item` parameter.

## Testing

Set `AMALGAMATED_TRACKING_NUMBER` and `AMALGAMATED_UNKNOWN_NUMBER` outside the repository and run
`npm run test:carriers:live -- carriers/amalgamated-distribution`.
