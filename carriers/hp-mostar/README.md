# Hrvatska pošta Mostar

Hrvatska pošta Mostar (HP Mostar) is one of the three postal operators of Bosnia and Herzegovina, serving mainly the
Croatian-majority areas of the Federation. Its site is post.ba.

## How it works

1. `direct`: one `GET https://www.post.ba/servisi/pracenje-posiljke?tntnumber={number}`, as the tracking page's form
   sends it, with no cookie, token or CAPTCHA. The server draws the answer into the page.
2. `retry`: one more request when the first fails to reach the page or hangs. The first gets half of the budget.

## Notes

- The page writes the number it answered for back into its form, which must be the number asked. Its notice "Nema
  podataka za uneseni prijemni broj pošiljke", naming that number, is not found; any other notice is inconclusive.
- A found item gets a table of rows, oldest first: a row number, a time, an office and an event. The adapter reads
  the event names the page has shown into their stages (`statuses.json`) and others by the shared wording rules.
- Rows give no zone: each keeps its wall clock in `local_time`.
- The postcode the page writes in brackets after an office is dropped from the place.

## Limitations

- The tracker also answers items of BH Pošta and Pošte Srpske, in its own wording, so a found answer does not make an
  item Hrvatska pošta Mostar's.
- No delivery estimate, weight, service or proof of delivery.

## Numbers

The tracker follows express, registered, insured and parcel items, domestic and international, by their UPU S10
numbers, and its example is a registered letter posted in Bosnia and Herzegovina. [BH Pošta](../bh-posta/README.md)
and [Pošte Srpske](../poste-srpske/README.md) also issue S10 numbers ending in `BA`, so the suffix does not name the
operator. Generic postal detection keeps these numbers and no rule offers Hrvatska pošta Mostar: parcels reach it by
an explicit carrier or a universal provider's carrier name. The adapter takes S10 numbers of any post with a valid
check digit.

## Links

The form submits the number as `tntnumber` on the same page, so
`post.ba/servisi/pracenje-posiljke?tntnumber={number}` opens one item; the English page
`post.ba/services/track-and-trace` takes the same parameter.

## Testing

Set `HP_MOSTAR_TRACKING_NUMBER` outside the repository for a found item and run
`npm run test:carriers:live -- carriers/hp-mostar`. The not-found check asks an invented number, or
`HP_MOSTAR_UNKNOWN_NUMBER` when set.
