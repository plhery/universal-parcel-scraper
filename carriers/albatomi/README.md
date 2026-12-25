# Albatomi

Albatomi's tracking page is asked about an AWB; only its answer for an unknown one can be read.

Albatomi carries parcels between Romania and Italy with its own vehicles, and delivers across
Romania. Its site is albatomi.ro.

## Numbers

No public page shows an Albatomi number. The tracking form takes 6 to 40 characters, and its
example is seventeen letters and digits, which any carrier's number can look like, so there is no
rule.

## How it works

One `GET https://albatomi.ro/tracking?awb={number}`, the address the page's form opens, without a
session or a CAPTCHA. The server writes the answer into the page. A lookup that fails to reach the
tracker or hangs gets one more try.

- The page's field must hold the AWB asked.
- The alert "AWB-ul nu a fost găsit." is an AWB Albatomi does not hold: not found. Another alert is
  inconclusive.
- HTTP 429 is a rate limit, and another HTTP answer, a redirect among them, an unavailable tracker.

## Limitations

- A parcel's page is not read. The server draws it, so the page's scripts do not tell its layout,
  and no public number shows one. The lookup then ends as a changed page (`schema`), and the
  tracking link opens the parcel on Albatomi's own page.
- The page lists the steps a parcel goes through, "Livrat" (delivered) among them, below every
  answer. They are its legend, not a status.

## Links

`albatomi.ro/tracking?awb=` opens the tracker on one AWB. A pasted link gives its AWB.

## Testing

Run `npm run test:carriers:live -- carriers/albatomi`: it asks an invented AWB, or
`ALBATOMI_UNKNOWN_NUMBER` when set.
