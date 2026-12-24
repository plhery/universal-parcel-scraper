# Vélocité

Vélocité jobs are tracked on its own tracker.

Vélocité delivers by bike and cargo bike in Lausanne, on the Riviera (Vélocité Riviera, Vevey), in Yverdon and in
Valais; national legs travel with swissconnect.

## Numbers

Its tracker asks for three digits, a hyphen and seven digits. Ten plain digits fit many carriers' numbers and no
public page shows a Vélocité code, so there is no rule.

## How it works

The home page's tracking box asks `dispo.velocite.ch/api/apitrack.php` for the code, in French, without a session
or CAPTCHA. The dispatch answers one JSON object with the job's status, a date and a signature. The adapter asks
the same, with the code's hyphen put back, and reads the status at its date as the job's current status. A lookup
that fails to reach the tracker or hangs gets one more try.

- A reply that says the code was not found ("L'envoi n'a pas été trouvé"), with no date, is not found.
- A status without a date is kept as a summary without a time.
- A reply that refuses the code's layout or gives no status is inconclusive. HTTP 429 is a rate limit, and another
  HTTP answer or a web page in place of the object an unavailable tracker.

## Notes

- The reply is a current status, not a history, so the answer is marked as a summary and other sources may add
  the job's scans.
- The page lists the signature as it comes. A name alone is read as who signed for a delivery; a picture never is.
- The date has no offset and is kept as a wall clock. The page shows it as it comes, so the adapter reads the
  dispatch's database form and the Swiss day-month-year form, with or without a time.
- PHP notices come before the object in some replies, the not-found one included; the adapter skips them.
- No public code is known, so the found reply is synthetic, in the layout the tracking box's script reads.

## Links

The tracker takes the code only from its form, so no address opens one job.

## Testing

Set `VELOCITE_TRACKING_NUMBER` outside the repository for a known job and run
`npm run test:carriers:live -- carriers/velocite`. The not-found check asks an invented code, or
`VELOCITE_UNKNOWN_NUMBER` when set.
