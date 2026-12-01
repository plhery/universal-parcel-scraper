# Onflight Couriers

Onflight Couriers (Onflight Couriers Limited) is a London courier that sends items in the city and worldwide.
Its site is onflight.co.uk. Select the carrier explicitly.

## How it works

1. `direct`: one `POST https://onflight.couriernavigator-secure.com/json/search/trackingdownload` with the
   number as `consign_note`, the search its Courier Navigator tracking page makes, without a login, cookie,
   CAPTCHA or browser.

The tracker runs on Courier Navigator, as [UBX UK's](../ubx-uk/README.md) does, and the adapter shares its
reader and status ids: the job must carry the number asked, an empty job list is read as not found, events
keep their wall clocks and are staged by their status id, and a job handed to another network hands on its
forwarding reference.

## Notes

- The page shows the forwarding reference of a job passed on, without a link to its tracker, and flight legs
  from a separate request, which are not read. The adapter hands the reference on, and names the network only
  when the reply's link and the reference's shape agree.

## Limitations

- No found reply has been seen, so the fixtures are synthetic, shaped as the page's scripts read the reply.

## Numbers

Onflight Couriers publishes no number format, and no public page shows one of its job numbers, so there is no
rule.

## Links

The tracking page on its Courier Navigator host opens numbers from its `consign_note` parameter. The portal
page on onflight.co.uk loads the tracker from this host.

## Testing

Set `ONFLIGHT_COURIERS_TRACKING_NUMBER` and optionally `ONFLIGHT_COURIERS_UNKNOWN_NUMBER` outside the
repository and run `npm run test:carriers:live -- carriers/onflight-couriers`.
