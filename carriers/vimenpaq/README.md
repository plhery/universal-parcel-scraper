# Vimenpaq

Vimenpaq is a Dominican courier of Grupo Vimenca. It runs mailboxes in Miami and Spain for
shoppers in the Dominican Republic and ships between its branches in the country. Tracked
through the lookup the tracking page of its app makes.

## How it works

1. `direct`: one
   `POST https://ssl3.controlbox.net:8443/vimenpaq/APIVimenpaqClientes/api/Consultas/RastreoGuia?tracking={number}`
   with the JSON body `"{}"`, as the tracking page Vimenpaq's app opens sends it. It needs no
   account, cookie, key or browser. The JSON reply is the guide's record with its status rows.
2. `retry`: the same request once more when the first fails to reach the API or hangs. The
   first gets half of the budget, so the retry fits in the rest.

- An unknown number is HTTP 200 with the same record left empty: no guide number and no rows.
  A 404 or a redirect is a moved route.
- The guide must carry the number asked, as its own number or as the tracking number it holds.
- Recognition makes the same request.

## Notes

- Vimenpaq runs on ControlBox, a courier platform. Its website links a ControlBox tracking
  form that renders the guide on the server, often with dates only; the adapter reads the JSON
  of the customer API instead, whose rows carry full clocks. [`controlbox.ts`](controlbox.ts)
  holds the request and the parser another ControlBox tenant can share; the API address, the
  name and the status map are Vimenpaq's.
- Each row's `CreatedDate` is a wall clock with no zone, so clocks stay `local_time`.
- A delivery's comment names who took the parcel, then the number of their identity card: the
  name is `signed_by` and the number is never read. A comment without such a number names nobody.
  The comments of the other rows are not read: they hold branches, shelves and bags, and at times
  the name of the person the parcel waits for.
- The guide's weight comes without its unit, so it is not read.

## Tracking form

Other firms on ControlBox link the tracking form the platform serves them, `<base>rastreo.asp`, which
renders a guide on the server. [`rastreo.ts`](rastreo.ts) reads it for
[Los Dorados Cargo](../los-dorados-cargo/README.md), [Jireh Ze-Al](../jireh-ze-al/README.md),
[Costa Courier](../costa-courier/README.md), [Abecargo Express](../abecargo-express/README.md),
[ExtraEquipaje](../extraequipaje/README.md) and [Globalexs](../globalexs/README.md).

- The form posts `nrogui`, `Submit` and `ffw=00001`. Hosts under `cbone.controlbox.net` answer
  HTTP 500 with an ASP error below the page, found or not, and the page is read all the same. A
  firm whose subscription lapsed is redirected to the form's start page.
- A number the firm does not know gets a box saying "Guía no encontrada" and "no hay guías
  relacionadas a este número de tracking" above the number asked. Only that box is a not-found
  answer.
- Scripts and comments are left out before anything is read: the scripts hold the row markup as
  templates and the not-found wording in a dictionary. A guide's card must show the whole number
  asked, and the page must list as many rows as its count says.
- Rows come newest first, each with a month-first clock, a wording and a comment. Classic ASP
  writes midnight as the date alone, so a row given no time keeps its date alone. Comments are free
  text and are not read.
- Some hosts send Latin-1 under a UTF-8 header, others UTF-8 with Latin-1 in its comments. Each
  UTF-8 sequence is read as UTF-8 and any other byte as Windows-1252.
- The page's scripts can add rows from a courier in Colombia in the browser. Those are not read.
- Older tenants serve a table template whose found page has not been seen, and none of them is read.

## Limitations

- No location, estimate, service or delivery time as an instant.
- The lookup does not know mailbox guides; Vimenpaq shows those in its customers' accounts.

## Numbers

The adapter takes 8 to 30 letters and digits, with at least one digit: a guide number, or the
tracking number a guide holds. There is no detection rule.

## Links

The website's tracker posts the number in a form, so no address opens one parcel.

## Testing

`npm run test:carriers:live -- carriers/vimenpaq`, with `VIMENPAQ_TRACKING_NUMBER` and
optionally `VIMENPAQ_UNKNOWN_NUMBER` set outside the repository.
