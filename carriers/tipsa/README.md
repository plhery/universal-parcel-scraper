# TIPSA

Tracks TIPSA's 22-digit references through the shipment page its `datos_env.php` link
opens. The locator form on tip-sa.com and the `datos_prestashop.php` shop link also ask for
the destination postcode and answer a wrong one like an unknown reference; this link does
not ask.

## How it works

1. `direct`: `GET https://aplicaciones.tip-sa.com/cliente/datos_env.php?id={number}`,
   where the link on `www.tip-sa.com` redirects. A known reference answers a redirect to
   `dinapaqweb.tipsa-dinapaq.com/dinapaqweb/detalle_envio.php` with a service id and a
   `dd/MM/yy` date. An unknown one answers a page that refreshes to `error_env.html`
   ("envío no localizado"): not found, after one request. Any other target or answer is a
   changed page and is not followed. The shipment page is ISO-8859-1.

## Notes

- A 22-digit reference is the charge agency, the origin agency (six digits each) and the
  waybill (ten). The page must repeat the reference in its read-only field and in the
  three hidden agency and waybill fields.
- The history table, the sender (`Remitente`), the weight (`Kilos`) and the recipient's name,
  street, postcode and town are read. The page masks names and streets with asterisks, and the
  recipient's stay as it shows them; a masked sender is skipped. The recipient's postcode tells the
  destination country: TIPSA writes a Portuguese one as a 6 and its four digits, where Spain's stop at 52. The
  addresses show the four digits alone.
- Once the parcel is delivered, the page's delivery data names who took it (`Receptor`,
  `signed_by`), and its note (`Observaciones`) follows `ENTREGADO` in brackets and is the
  `delivery_note`. Until then the note is the remark the parcel was sent with, under the same
  label in the general data, unless it holds a telephone number.
- The page names the destination agency with its street, postcode and town: the `pickup_point` of a
  parcel that waits there or was collected there. Its postcode and the recipient's have the same
  label, so each is read under its own heading.
- The shop reference, contact person, piece count and volume are not read.
- Each history cell repeats its text in a tooltip span; only the visible span is read.
  A provider that reads both relays `ENTREGADOENTREGADO`.
- Times: the history keeps Madrid time for every agency, Portuguese ones included, and
  `timezone` is `Europe/Madrid`. The proof of delivery shows the local time: the same as
  the history's delivery row for deliveries in Spain, an hour earlier in Portugal.
- Labels map through `status.ts`; others fall to the shared Spanish wording rules, and
  stay unmapped when those don't know them either.
- The destination agency reads the parcel again as it loads the van, mostly at the round's
  (`REPARTO`) minute, sometimes minutes or hours later. Agency reads that follow the round
  on its day, with no other activity between, belong to it: they keep its out-for-delivery
  stage as notices (`stage_source` `none`), so the wording itself reads one stage, in transit.
  After any other activity, an agency read means the parcel is in transit again.
- A parcel waiting at the agency ("Pendiente de recoger en Tipsa") and collected there gets an
  agency read and a `REPARTO` minutes before `ENTREGADO`: the counter handing it out, not a
  round. Those rows keep the wait's stage; a round that delivers later is a round.
- A row's place (`POBLACIÓN`) is the town of the agency that recorded it. Hub reads name
  their hub ("LECTURA EN HUB BAILEN"). TIPSA's central agency is at San Fernando de
  Henares, where the Madrid hub's reads are placed, and reads of other hubs, Bailén's and
  Barberà del Vallès's among them, can carry that town hundreds of kilometres from the hub.
  Such a read is placed at the hub its wording names.
- Detection only suggests TIPSA: CTT Express numbers share the agency, agency, waybill
  layout, and every six-digit agency code seen so far starts with 0. Recognition asks
  TIPSA first for such numbers.

Links to tip-sa.com's home page and its `datos`, `datos_env` and
`datos_prestashop` shipment pages name TIPSA; its other pages name none.

## Limitations

- Ten-digit waybills can't be looked up without their agency codes, so detection does not offer
  TIPSA for them and recognition asks it only about 22-digit references.
- TIPSA's agency codes are a zero and a postcode, so a reference from provinces 01 to 09, or
  from the `000010` account, has CTT Express's layout. Detection selects CTT Express when the
  origin agency is in CTT Express's published list; otherwise it offers both, and recognition
  asks TIPSA first.
- An expired history and an unknown reference get the same not-located page.

## Testing

`npm run test:carriers:live -- carriers/tipsa` sends a well-formed
unknown reference. Set `TIPSA_TRACKING_NUMBER` to a real reference to read one history.
