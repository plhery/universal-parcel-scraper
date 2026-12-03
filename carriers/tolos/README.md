# Tolos

Tolos parcels use enabled universal providers. There is no dedicated adapter.

Tolos is the brand of MOA Logistics (주식회사 모아 로지스틱스) in Seoul, which flies parcels from
Korea to Singapore, Taiwan, Malaysia and the United States, offers warehousing in Singapore and
shopping-agent services for Singapore and Taiwan. Its site is moalogis.kr, where tolos.asia leads.

## Numbers

Its tracker takes the house air waybill number and other references. No public page shows one,
so there is no rule. Parcels for Taiwan, the United States and Malaysia often continue under
another carrier's number, which the tracker shows.

## Why there is no adapter

The tracker on its home page posts the number as `shipping_no` to `track_ajax.php`, without a session or
CAPTCHA, and gets JSON. An unknown number gets `{"result": false}`. The page's script draws a found reply from
`result.list`, keyed by house air waybill, whose rows carry a code (`rCode`: 31 and 48 start the delivery, 33
ends it), Korean wording (`rTrackingNmKr`), a country, and a date and a time as separate strings. For some
Taiwan, United States and Malaysia services it also opens the next carrier's tracker. No public number has
shown a found reply, so the date and time formats are not known. An adapter can follow.

## Links

The tracker looks numbers up in place, and the home page does not read a number from its
address, so no address names one.

## Testing

Provider live-test inputs and commands are in the
[provider READMEs](../../providers/README.md).
