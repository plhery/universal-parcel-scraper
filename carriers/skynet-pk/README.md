# SkyNet Pakistan

SkyNet Pakistan is the SkyNet Worldwide Express network's courier in Pakistan, based in Karachi, carrying international
export and import express, domestic and e-commerce parcels. Track123 lists it as Skynet(PK). Its tracking page is the
Pakistan page of the network's site, snwwe.com.

## How it works

1. `direct`: one `GET https://www.snwwe.com/pk-en/track-shipment?AWB={number}`, the page a visitor opens, with no
   cookie or token. The server writes the tracker's answer into the page's script as `var data={...}`.
2. `retry`: one more request when the first fails to reach the site or hangs. The first gets half of the budget.

## Notes

- The answer names its waybill, which must be the number asked. No events, service, destination or reference is a
  number the tracker holds nothing under; a service or destination without events is listed without a history.
- The page's own script posts the number to `/Home/SkynetAWB/{number}`, but that route answers with the same page, so
  the adapter reads the page.
- The page answers numbers of other SkyNet network members too, such as a parcel collected in Karachi and delivered by
  the Canadian member.
- Events come newest first. Their `/Date(ms)/` clocks hold the scanning place's wall clock as if it were UTC, as the
  page's printed date and time show, so they are kept as wall clocks with the place, `town, country`.
- Events are staged by their name, with the page's details as the description. `Held in Branch` is an exception, as
  the page shows it. A message sent to the recipient keeps the stage of the scan before it.
- The second details field, which the page shows only in its delivered banner, is free text that can carry phone
  numbers and names. Only the message sent to the recipient is read there, for the shipper it names and the duties
  to pay. The shipper's reference is not read, nor the proof of delivery, which asks for the destination postcode.
- The destination's town is the address until a scan names it.

## Limitations

- No delivery estimate or weight. Event names not seen yet are staged by the shared wording rules.

## Numbers

The page takes any text and names no shape, so there is no rule and detection never offers the carrier: parcels reach
it by an explicit carrier or a universal provider's carrier name. The adapter takes 6 to 30 letters and digits.

## Testing

Set `SKYNET_PK_TRACKING_NUMBER` (and `SKYNET_PK_UNKNOWN_NUMBER` for the not-found answer) outside the repository and
run `npm run test:carriers:live -- carriers/skynet-pk`.
