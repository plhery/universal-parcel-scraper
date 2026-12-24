# Fast Track

Fast Track parcels are tracked on its own tracking page's services.

Fast Track, the trading name of Servicios Logísticos Integrados S.R.L. in Avellaneda, Buenos
Aires, is an Argentine logistics company that delivers the last mile and carries courier imports
and exports. Its site is fasttrack.com.ar.

## Numbers

No public page shows one of its tracking codes, so there is no rule. Both services refuse a code
that is not 8 to 20 letters and digits before looking it up, and so does the adapter.

## How it works

The tracking page asks one of two JSON services on its own site, for national or international
shipments, without a session or CAPTCHA: `wp-json/package-tracker/v1/nacional` or
`.../internacional`, with the code as `code`. Nothing in a code's layout says which service holds
it.

1. `direct`: the national service, the form's default.
2. `retry`: one more try when that request fails to reach the site or hangs.
3. `international`: the international service, only for a code the national one does not hold,
   with one more try the same way.

The adapter reads the shipment's state, the scans' state, detail, date and hour, and the agreed
delivery date. The name each scan holds (`receptor`) is left out: the page prints it without a label,
so it may be the addressee as well as who took the parcel.

- The national service's "Tracker no encontrado." is a code it does not hold. A code that both
  services answer so is not found.
- A shipment with no scans has no history yet. Another error message is inconclusive.
- The international service answers HTTP 500, "Error del servicio de seguimiento", for every
  invented code, as it would when it fails. That answer is an unavailable tracker, never a missing
  parcel, so a code neither service finds comes back as an unavailable tracker.
- HTTP 429 is the site's limit of a few lookups a minute across both services. HTTP 400 is a code
  the services refuse, which is invalid input. Another HTTP answer is an unavailable tracker.

## Notes

- The parcel's stage is the shipment's state when the shared wording rules read it, else the
  newest scan's. A scan is staged by its state, else by its detail.
- A scan's date and hour have no offset and are kept as a wall clock, as the page shows them.
- The reply does not repeat the code in the fields the page reads, so it cannot be checked
  against the code asked for.
- Who received the parcel is read from its delivery scan.
- No public code is known, so the found reply is synthetic, in the layout the tracking page's
  script reads, and no rule offers Fast Track.

## Links

The tracking page looks codes up in place, so no address names one.

## Testing

Set `FASTTRACK_AR_TRACKING_NUMBER` outside the repository for a found parcel and run
`npm run test:carriers:live -- carriers/fasttrack-ar`. The not-found check asks the national
service for an invented code, or `FASTTRACK_AR_UNKNOWN_NUMBER` when set.
