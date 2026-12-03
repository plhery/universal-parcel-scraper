# Posta Uganda

Tracks the S10 items Posta Uganda holds through the lookup the public Mail Tracking page of its
e-Posta portal makes.

Posta Uganda is the national post of Uganda. Its site is ugapost.co.ug, and its e-Posta portal is
on eposta.ug.

## How it works

1. `direct`: one `PUT https://api.prod.epostasys.ug/mail/tracking/<code>`, without a body, as
   client.eposta.ug's Mail Tracking page sends it. It needs no account, cookie, token or browser,
   although the page sends an empty bearer token.
2. `retry`: a lookup that fails to reach the tracker, or hangs, is sent once more within the budget.
   The first try gets half of the budget.

- The reply is `{ error, message, data, status }`. A 404 with "No Details Found" is not found, for
  recognition too; a 404 that is not the tracker's reply is a moved route.
- `data` is the mail item, or a list of them. An item that names its code must name the whole code
  asked for. The page does not track ordinary mail online (`mailGroup` ORDINARY), which is a known
  item without history.
- A 429 is a rate limit, a bot check a challenge, and a redirect a moved route.

## Notes

- A scan is one of `details`: e-Posta's status, a description and `createdAt`. The page leaves out a
  row without a status, and so does the adapter. The status sets the stage; INTIMATED, the
  addressee told to collect, is the page's "Ready For Pick Up". PENDING and READY are mail waiting
  on an office's action and keep the stage before them. A status the map does not know is staged
  by the shared wording rules on its description.
- The description is the scan's wording, else the page's words for its status.
- A clock with a zone is an instant; one without keeps its wall clock.

## Limitations

- The tracker has no ETA, weight, service, office, sender, recipient or signatory.
- No found reply has been seen live: the parser follows the page's script, and its fixtures are
  synthetic.
- Its main site's EMS Tracking link opens the EMS Cooperative's tracker, which the adapter does not
  ask.

## Numbers

Its items carry UPU S10 numbers ending `UG`, which postal detection reads. No public page shows
one, so there is no rule of its own.

## Links

Its tracking page does not read a number from its address, so no link names it.

## Testing

`npm run test:carriers:live -- carriers/posta-uganda`, with `POSTA_UGANDA_TRACKING_NUMBER` set
outside the repository. Optionally set `POSTA_UGANDA_UNKNOWN_NUMBER` to check a code the tracker
does not hold.
