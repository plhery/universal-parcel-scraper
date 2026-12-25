# SCS Express

Tracks jobs of SCS Express, a Hong Kong express firm with offices across Asia and in Europe. The
tracking box on www.scsexpress.com posts to `listpods.php`, which answers a server-rendered page.

## How it works

1. `direct`: one POST of the site's tracking form to `listpods.php` (`AWBNo` the number,
   `language` its default, `big5`), which answers a page with a table per job: its manifest and
   its scans (date, time, station, status), oldest first. An unknown number gets a page saying
   "No Record" alone, the only not-found.
2. `retry`: the same request once more after it fails to reach the tracker or hangs.

The page needs no session, cookie, account or referring page. Recognition asks the same page.

## Notes

- No public SCS Express number has been seen. A found job is read in the layout the tracker
  gives, and its own wordings have not been collected, so the status map holds none: the shared
  wording rules stage the scans they read, and the rest keep no stage.
- Job numbers are dense. The adapter posts one number at a time although the form takes ten, and
  reads only the job whose `JOBNO` is the whole number asked; a page naming other jobs is no
  answer for it. No number shape is known, so it asks any number of six to thirty letters and
  digits with a digit.
- "Error!" is the tracker's answer to a request without the form, so it is a failed request,
  never not found.
- Scans keep their wall clocks: the stations sit in several zones and the page states none.
- The manifest is not read. No page with a delivery has been seen, so whether its line names who signed
  isn't known: such a name is cut from the wording and not read.

## Limitations

- No delivery estimate, weight, service name, countries or delivery carrier, and no instants.

## Numbers

No public page shows an SCS Express number, so there is no rule and the corpus holds no sample.
Detection never offers the carrier: parcels reach it by an explicit carrier or a universal
provider's carrier name.

## Links

The tracker reads no number from an address: the form posts it. The tracking link opens the
site's home page, where the tracking box is.

## Testing

Set `SCS_EXPRESS_TRACKING_NUMBER` (and `SCS_EXPRESS_UNKNOWN_NUMBER` for the not-found answer)
outside the repository and run `npm run test:carriers:live -- carriers/scs-express`.
