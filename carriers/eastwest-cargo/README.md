# Eastwest Cargo Services

Eastwest Cargo Services (Eastwest Cargo Services Ltd) is a cargo firm in Castle Donington, near Derby. Its
site is eastwestcargo.co.uk. Select the carrier explicitly.

## How it works

1. `direct`: one `POST https://eastwest.couriernavigator-secure.com/json/search/trackingdownload` with the
   number as `consign_note`, the search its Courier Navigator tracking page makes, without a login, cookie,
   CAPTCHA or browser.

The tracker runs on Courier Navigator, as [UBX UK's](../ubx-uk/README.md) does, and the adapter shares its
reader and status ids: the job must carry the number asked, an empty job list is read as not found, events
keep their wall clocks and are staged by their status id, and a job handed to another network hands on its
forwarding reference.

## Notes

- The page shows the forwarding reference of a job passed on, without a link to its tracker. The adapter hands
  the reference on, and names the network only when the reply's link and the reference's shape agree.

## Limitations

- No found reply has been seen, so the fixtures are synthetic, shaped as the page's scripts read the reply.

## Numbers

Eastwest Cargo Services publishes no number format, and no public page shows one of its job numbers, so there
is no rule.

## Links

The tracking page on its Courier Navigator host opens numbers from its `consign_note` parameter. The Track &
Trace page on eastwestcargo.co.uk links the tracker on this host.

## Testing

Set `EASTWEST_CARGO_TRACKING_NUMBER` and optionally `EASTWEST_CARGO_UNKNOWN_NUMBER` outside the repository and
run `npm run test:carriers:live -- carriers/eastwest-cargo`.
