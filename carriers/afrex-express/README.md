# Afrex Express

Afrex Express parcels use enabled universal providers. There is no dedicated adapter.

Afrex Express, of Afrex Group Ltd in Dar es Salaam, delivers parcels across Dar es Salaam's wards
and to Tanzania's other regions. It is on the Tanzania Communications Regulatory Authority's
[register of postal and courier licences](https://www.tcra.go.tz/services/licenses/pc).

## Numbers

No public page shows one of its tracking numbers. The form's example is a placeholder, so there is
no rule.

## Why there is no adapter

The site is a single-page app whose tracking page reads the `shipping_requests` table of its
Supabase project with the page's public anon key, by tracking number and then by request id. With no
public number to check the reply against, there is no adapter; that read is the lead for one. Its
messages name afrexexpress.com, which does not resolve; the tracker is on afrex.co.tz.

## Links

`afrex.co.tz/track?tracking=<number>`, or `?t=<number>`, opens one shipment. The visitor's form is
at `afrex.co.tz/book?section=track`.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
