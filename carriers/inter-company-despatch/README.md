# Inter Company Despatch

Inter Company Despatch (ICD) is the courier division of Blair Consular Services, delivering the same day and
overnight in the United Kingdom and abroad. Its site is icdcouriers.co.uk, which is offline; Blair Consular's
site keeps its tracking page. Select the carrier explicitly.

## How it works

1. `direct`: one `POST https://icd.couriernavigator-secure.com/json/search/trackingdownload` with the number as
   `consign_note`, the search its Courier Navigator tracking page makes, without a login, cookie, CAPTCHA or
   browser.

The tracker runs on Courier Navigator, as [UBX UK's](../ubx-uk/README.md) does, and the adapter shares its
reader and status ids: the job must carry the number asked, an empty job list is read as not found, events keep
their wall clocks and are staged by their status id, and a job handed to another network hands on its forwarding
reference.

## Limitations

- No found reply has been seen, so the fixtures are synthetic, shaped as the page's scripts read the reply.

## Numbers

Inter Company Despatch publishes no number format, and no public page shows one of its job numbers, so there is
no rule.

## Links

The tracking page on its Courier Navigator host opens numbers from its `consign_note` parameter. Blair
Consular's ICD tracking page sends its form to the same tracker.

## Testing

Set `INTER_COMPANY_DESPATCH_TRACKING_NUMBER` and optionally `INTER_COMPANY_DESPATCH_UNKNOWN_NUMBER` outside the
repository and run `npm run test:carriers:live -- carriers/inter-company-despatch`.
