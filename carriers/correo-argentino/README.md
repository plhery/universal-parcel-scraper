# Correo Argentino

Tracks Correo Argentino items, its own, those other posts send to Argentina and the parcels of
Argentine shops, through the lookup behind Correo Argentino's tracking forms.

## How it works

The tracking forms on correoargentino.com.ar post a number to
`sites/all/modules/custom/ca_forms/api/wsFacade.php`, which answers with an HTML fragment the page
inserts. One lookup is one form-encoded POST of the fields the page's script sends:

- an item numbered in Argentina goes to the national form, `action=ondnc`, as its service letters,
  nine digits and country in `producto`, `id` and `pais`;
- an item from abroad goes whole to the international form, `action=oidn`, in `id`;
- a shop's reference goes whole to the e-commerce form, `action=ecommerce`, in `id`.

No account, key, cookie, CAPTCHA token or browser is needed; the forms' CAPTCHA is switched off in
the page's script. A lookup that fails to reach the site is tried once more within the budget.

The reply must name the whole requested number, except the e-commerce form's, which names the item
by the code on its label and must give a valid one ending `AR`. A name whose serial lacks its leading
zeros is read with them. Each history needs its known columns and the movement count printed under
it. "No se encontraron resultados", alone, is the only missing item.
The form's other notice and the PHP warnings the lookup prints when its backend fails are
inconclusive. The site's firewall page, even with HTTP 200, and HTTP 403 are challenges; other HTTP
errors and malformed replies keep their own failure kinds. Recognition uses the same lookup.

## Numbers

The adapter takes S10 item codes with a valid check digit from any country and shops' references,
and refuses anything else without a request. A code ending `AR` is asked on the national
form; the international form does not find it, nor does the national form a foreign code. Detection
names Correo Argentino for the series it issues and its tracker answers (`correo-argentino-own`: C,
E, H, L, M, R or S first, `AR` last, a passing check digit). Generic postal detection keeps other
S10 codes, and one ending `AR` only suggests Correo Argentino, which recognition asks first. Mail a
provider reports as bound for Argentina is looked up here by its S10 code.

A shop's reference has 23 characters: `000` and the client's digits, a serial with at least one
letter, then three digits. It is the number shops send their customers, from the MiCorreo service.
Detection names Correo Argentino for it (`correo-argentino-shop`). References of 23 digits without a
letter are not taken, as the form did not know the one tried. The site also has a form for Mercado
Libre shipments, for which no live number was found.

## Notes

The international form's reply holds the item's IPS events, as the origin post and Correo
Argentino recorded them, and, once the item reached Correo Argentino's network, its national
history under the domestic number it got there. The adapter joins both into one history, ordered by
the wall clock each scan had where it was made.

The national history's scans are read on Buenos Aires' clock: its delivery rounds and branch scans
fall in Argentina's working hours. The IPS rows carry no zone, and the foreign posts' rows stay local
times. Argentina's own, marked "(Inb)", are on UTC: an item's customs data and release stand there
three hours after the same steps of its national history. Before September 2026 some of them
came on Argentina's clock, so an older row stays a local time. `clock.ts` holds this for the copies China
Post, 17TRACK and Ship24 give.

The national history splits a delivery visit into "INTENTO DE ENTREGA" and a status column saying
how it went. The adapter joins them, as in "INTENTO DE ENTREGA: ENTREGADO", because the event alone
reads as a failed attempt. The plant of "EN ESPERA EN SUCURSAL" is the office the item waits at: the
`pickup_point`, while it waits there and once it is collected. IPS events keep their English names and leg, followed in brackets by the
reason and the action columns. The map reads both; wording
it does not know goes to the shared rules. After "PLAZO VENCIDO NO RECLAMO", nobody collected the
item in time and it goes back to its sender, so its later movements are its return. A shop's parcel
starts with "PREIMPOSICION", its label, at a plant that is only the post's own name and is left out.

The code on a shop's label is the `canonical_tracking_number` of its reference. The AFIP customs box
and the payment line carry neither a date nor an amount, so they are not read, nor is the domestic
number of an item from abroad, whose history is already joined.

## Limitations

The tracker has no estimated delivery date, service name, weight, recipient or proof of delivery,
and its clocks have no offsets. An item from abroad that has not reached Argentina has only local
times.

## Links

Shops link to the forms with the number in `id`, as `/formularios/e-commerce?id=`, and it is read
from there. The reader's link opens a shop's reference and an item from abroad this way, each in its
own form, which fills the number in and leaves the search to the reader. An item numbered in
Argentina opens the national form empty: its address cannot set the service letters, a list on the form.
The former tracker took a whole inbound number in the path of
`correoargentino.com.ar/seguimiento_envios/consultar/oidn/`; only that number is read from it.

## Live test

Set `CORREO_ARGENTINO_TRACKING_NUMBER` to a number ending `AR` outside the repository and run
`npm run test:carriers:live -- carriers/correo-argentino/adapter.live.test.ts`. Optionally set
`CORREO_ARGENTINO_INBOUND_NUMBER` to an item from abroad, `CORREO_ARGENTINO_SHOP_REFERENCE` to a
shop's reference and `CORREO_ARGENTINO_UNKNOWN_NUMBER` to check a number without history.
