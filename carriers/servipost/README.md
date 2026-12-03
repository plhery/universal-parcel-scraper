# ServiPost

ServiPost items are tracked on its own tracker.

ServiPost (Valenciana de Notificadores, Valnot) is a private postal operator in Paterna, Valencia,
with offices in Castellón and the Canary Islands. It delivers administrative notifications,
certificates and census letters for councils and companies.

## Numbers

The tracker reads the code printed on the notice left for the recipient. No public page shows
one, so there is no rule.

## How it works

The tracker at `localizador.servipost.es/localizador` is a Livewire form, without a CAPTCHA. The
adapter opens the page for its session, form state and token, then posts that state with the code
and a call to `submit` to `/livewire/update`, as the form does. The form's new state carries the
code back and the item's latest status. A lookup that fails to reach the tracker or hangs gets one
more try, from a new session.

- The status "No existe" is a code the tracker does not hold: not found.
- A reply for another code, a form error message, or a form that did not run the lookup is
  inconclusive. A field the form refuses is invalid input. HTTP 429 is a rate limit, and another
  HTTP answer, such as 419 for an expired session, an unavailable tracker.

## Notes

- The page shows the latest status alone, without a date, so a found item is a summary without a
  clock and no history. The shared wording rules stage the status; the colour the page gives it is
  not read.
- No public code is known, so the found reply is synthetic, the not-found update with a status in
  its place, and no rule offers ServiPost.

## Links

The tracker takes numbers only in its form, so the catalog sends people to the tracking page.

## Testing

Set `SERVIPOST_TRACKING_NUMBER` outside the repository for a known item and run
`npm run test:carriers:live -- carriers/servipost`. The not-found check asks an invented code, or
`SERVIPOST_UNKNOWN_NUMBER` when set.
