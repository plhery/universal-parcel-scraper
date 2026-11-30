# Wanmeng Supply Chain

Wanmeng Supply Chain parcels use enabled universal providers. There is no dedicated adapter.

Wanmeng Supply Chain (万盟供应链) is a Shenzhen forwarder selling international express, FBA freight
and warehousing. Its site is wmengscm.com.

## Numbers

No public page shows a Wanmeng number, so there is no rule.

## Why there is no adapter

Its tracking page is its own page on NextSLS's shared tracker, which asks
`GET tracking.nextsls.com/rest/trace/tracking/lists?app=6682886a73f0425df76f636d&number=` and gets JSON; a
made-up number gets a generic failure, and no public number is known to see a found reply.

## Links

The NextSLS tracking page takes the number in its form, so no address is used as a template.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
