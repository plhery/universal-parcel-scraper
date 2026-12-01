# Quickshift UK

Quickshift UK (Quickshift U.K. Ltd) is a courier in Crawley Down, West Sussex, with same-day, overnight and
international services and warehouses at Gatwick and Heathrow. Its site is its Courier Navigator host. Select
the carrier explicitly.

## How it works

1. `direct`: one `POST https://quickshift.couriernavigator-secure.com/json/search/trackingdownload` with the
   number as `consign_note`, the search its Courier Navigator tracking page makes, without a login, cookie,
   CAPTCHA or browser.

The tracker runs on Courier Navigator, as [UBX UK's](../ubx-uk/README.md) does, and the adapter shares its
reader and status ids: the job must carry the number asked, an empty job list is read as not found, events
keep their wall clocks and are staged by their status id, and a job handed to another network hands on its
forwarding reference.

## Limitations

- No found reply has been seen, so the fixtures are synthetic, shaped as the page's scripts read the reply.

## Numbers

Quickshift UK publishes no number format, and no public page shows one of its job numbers, so there is no
rule.

## Links

The tracking page on its Courier Navigator host opens numbers from its `consign_note` parameter.

## Testing

Set `QUICKSHIFT_UK_TRACKING_NUMBER` and optionally `QUICKSHIFT_UK_UNKNOWN_NUMBER` outside the repository and
run `npm run test:carriers:live -- carriers/quickshift-uk`.
