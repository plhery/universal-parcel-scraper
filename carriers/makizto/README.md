# Makizto

Makizto parcels use enabled universal providers. There is no dedicated adapter.

Makizto Uganda Limited of Ntinda, Kampala, delivers parcels the same day within Kampala, Entebbe and
Mukono, overnight to Uganda's major towns and within two to three days to remote areas. It is on the
Uganda Communications Commission's [list of licensed courier
operators](https://www.ucc.co.ug/postal-and-courier/).

## Numbers

The tracker asks for six digits, and the app that books shipments draws them at random, so a rule
would claim any six-digit number. No public page shows one, so there is no rule.

## Why there is no adapter

The site's tracking link opens a single-page app that reads the `shipments` and `status_history`
tables of its Supabase project with the page's public anon key. With no public number to check the
reply against, there is no adapter; that read is the lead for one.

## Links

`makizto-track-and-tr-bbgb.bolt.host/#/track/<number>` fills the app's form with the number, and the
visitor then presses Track.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
