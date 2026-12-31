# SPX Express Brazil

SPX Express Brazil is Shopee's delivery network in Brazil. It collects from sellers in Brazil,
carries Shopee's parcels from overseas sellers through its own warehouses abroad and Brazilian
customs, and delivers to the door.
Tracked through the lookup its tracker makes. `spx-ph` covers the Philippine network, whose
numbers carry a PH prefix.

A marketplace label of 28 characters is a shipment number followed by `SPXLM` and eight
digits. The orders answer the whole label and name the shipment number in it, which they do
not hold alone; the fleet feed holds the shipment number only. Both answers are bound to the
label's first fifteen characters.

## How it works

1. `direct`: one `GET https://spx.com.br/shipment/order/open/order/get_order_info` with
   `spx_tn={number}&language_code=pt`, as the tracker sends it for the number in its address.
   It needs no cookie, token, signature or browser. The JSON reply has the parcel's scans,
   newest first.

- An unknown number is HTTP 200 with a non-zero `retcode` whose message says the order index
  found none (`find [0]`). The page shows "Sua busca não gerou resultados" for that and for any
  other failure, so only that message is not found; other failures are inconclusive, and their
  error names the refusal's codes, failing step and count, never its text. A 404 or a
  redirect is a moved route, and a web page in place of the JSON is a gateway's check.
- "not found spx order" is a number the orders do not hold: a label SPX has not taken in yet,
  or a parcel only the fleet feed holds. It is inconclusive with `portal_not_found`, the
  carrier's own answer that it holds no history yet, not an outage.
- The tracking object must name the number asked.
2. `legacy`: an order lookup that finds nothing, either a number its index finds none of
   (`find [0]`) or one its orders do not hold ("not found spx order"), or that is otherwise
   inconclusive, asks the fleet feed the tracker's scripts also read:
   `GET https://spx.com.br/api/v2/fleet_order/tracking/search` with
   `sls_tracking_number={number}|{seconds}{checksum}` and `x-language: br`. The checksum is the
   SHA-256 of the number, the time and the public checksum configuration SPX's Taiwanese and
   Philippine trackers share. The feed holds parcels the order system does not.

- The feed holds domestic parcels the order index finds none of.
- The feed's `-1217` is a parcel without scans. It answers an unknown number with a server error
  and a rejected checksum with empty data, so these leave the order lookup's answer;
  the reply must also name the number asked. The recipient's name is read, and the phone, which
  the feed masks, is not. A delivery keeps the recipient's name it puts in brackets.
- In Portuguese the feed sends `Start_Confiscation` with an empty message. The scan takes SPX's
  English wording for it, "Parcel has entered confiscation process".
- Recognition makes the same requests.
- A Shopee order number, six digits of the order's date and eight letters and digits, is not
  an SPX number: neither lookup holds one. Shopee's order page shows the label's number.

## Notes

- Each scan's `actual_time` is Unix seconds, so every scan is an exact instant. The page shows
  them in Brasília time, but the network also spans Brazil's other zones, so no wall clock is
  derived.
- `pt` is the page's own language code. Its lines name no one; the `pt-BR` lines put the
  recipient's name in brackets after a delivery, and the buyer's line adds who received the
  parcel. The adapter reads the `pt` line, which keeps a clause naming who received it and is
  staged without it. Who received the parcel is `signed_by`, from that line or the buyer's, which
  the scan then keeps as its `original_description`. A failed round adds the reply's reason
  (`reason_desc`) in brackets when its line does not give it.
  Scans without a Portuguese line keep their English tracking name.
- The page leaves out the rows SPX flags hidden. Most are bookkeeping and stay out. A pickup
  that collected nothing, import clearance, the arrival at the last-mile hub and a return's way
  back are kept: no row the page shows stands for them, and a return's first shown row comes
  days after the parcel turned back.
- A pickup that collected nothing (F001) leaves the parcel with its seller, so it is registered.
  One after the parcel was posted at a drop-off point leaves it at the point and reads accepted;
  read as a registration after the posting, it would put the parcel in transit. A pickup on hold
  in the fleet feed (`FMHub_Pickup_Onhold`, `SOC_Pickup_Onhold`) reads the same way. Its reason
  does not undo the posting: after one saying
  the sender had not prepared the parcel ("Remetente não preparou o pedido"), SPX collects the
  parcel from the point without a new posting.
- The fleet feed sends a bare "Delivering", with no hub, the day the order is created: the order
  handed to SPX's delivery chain, not a round, so it reads in transit. A hub's round, whose line
  opens with that hub in brackets, or the delivery follows hours or days later. The round is out
  for delivery and keeps its hub in the wording, so a stored row tells the two apart.
- Every scan keeps the place the reply gives, a pickup and a delivery too. Only scans at SPX's
  warehouses, forwarders, ports, hubs and sorting centres keep its coordinates: elsewhere they are
  a person's. The town a posting's wording names after it ("Pedido postado Cidade Exemplo - SP")
  is its place. A row stored without the place, or with the town in its wording, keeps its row.
  Facility addresses are not kept.
- A parcel in a centre's transport area waiting for its vehicle (A103) names the town in the middle of
  its wording. That town is its place when the reply gives none, and stays in the wording. The town of a
  parcel on its way to the next centre is not read as its place.
- Some facility wordings name their centre, origin or port after a colon ("Seu pedido saiu do
  centro logístico: Cidade Exemplo - SP"). The name leaves the wording, so it reads the same from
  town to town, and is the scan's place when the reply gives none: a departure from a logistics
  centre often names it only there. Rows stored with the name in their wording keep their row.
  A parcel waiting at an agency for its recipient (F601, "Pedido deve ser retirado na agência")
  names the agency's town the same way; that town is its place, and the reply's coordinates are
  not read for it. The agency's name and address are the `pickup_point`, until the
  parcel moves on.
- A customs check's finding is in the scan's reason, which SPX's own line gives after a colon at
  times ("…: RFB - Descrição insuficiente/incompleta"). The adapter always adds it that way, since
  "Em Devolução/Declaração Cancelada" tells a reader what the bare line hides. "Liberada" is the
  release, so that scan is in transit.
- The reply can list a customs check filed late among later scans; the history is ordered by
  the clocks.
- A fleet line opens with its hub in brackets. The hub leaves the wording and is the
  place of the hub taking the parcel in; a pickup or a delivery keeps none. A delivery
  round leaves from its hub, which is its place and stays in the wording. A drop-off
  point's line opens with the point's name in brackets and keeps it. A partner carrier's
  delivery opens with the partner's code, which is dropped. Neither gives a place.
  Line-haul lines name internal transfer and trip ids, which are dropped. An unloading,
  in English in every language, reads "Unloading" or "Unloaded" at the hub it names. When
  that hub's own scan takes the parcel in within a day after it, the unloading is left
  out, since that scan stands for the arrival. A line haul leaving names its next hub,
  which is not its place.
- A hub's code gives its kind, sometimes a third party's mark, its state and its name, and
  sometimes a site number: "SoC_SP_Cidade Exemplo_02". In places and wordings alike, a hub reads
  as its name, then its state, "Cidade Exemplo, SP", with the parts of a longer name joined by
  dashes. Read as written, the code can put the town in another country. A row stored with the
  code keeps its row.
- Tracking codes give the stages, and fleet statuses read like the order codes live parcels
  paired them with. A courier's hand-over at a service point ("Pacote entrege") is transit, as
  the page's milestones stay at sorting. Brazilian customs holding or inspecting a parcel is customs, its refusal to
  import is an exception. The F988 return announcement starts the return, as F680 does: the sorting
  scans after it carry the parcel back towards the seller, an exception, until a delivery round
  takes it to the buyer again or F999 confirms the seller's receipt. A fleet status with `Return_` before a
  transit status, such as `Return_SOC_Received`, is that way back too. A pickup called off
  before SPX had the parcel (F950) is an exception. So is a parcel lost (F969), seized by the
  authorities (F990) or disposed of (F996, "Pedido descartado"): it reaches neither the buyer nor
  the seller.
  A round that did not deliver ends in F650, or in A106 alone ("Um imprevisto ocorreu…"): a failed
  attempt. When both come for one round, A106 is a notice that keeps the round's stage. The page
  words every F650 alike, so the courier's reason in `reason_desc` ("Cliente Ausente", "Endereço
  não encontrado") follows the wording as "Motivo: …", SPX's word for one in the fleet feed.

## Limitations

- No delivery estimate, weight or delivery partner.
- The lookup also answers the numeric order reference its reply carries, which no rule claims.
- Neither lookup answers a label's `SPXLM` part alone.

## Numbers

Archived lookups on the tracker show BR followed by thirteen characters: twelve digits and a
final digit or letter, and the tracker still answers them. No other network issues that
layout, so the rule names SPX Express Brazil for it. Readers also type only a label's
`SPXLM` part, under which the orders find nothing. `SPXLM` is SPX's own, so
`spx-br-label-tail` names SPX Express Brazil for it, and the adapter refuses it before asking
and asks for the shipment number printed before it.

## Links

`spx.com.br/track?{number}`, with the number as the whole query string, is the address archived
lookups use, as on the Philippine tracker. After a search the tracker script moves to
`spx.com.br/detail/{number}`.

## Testing

`npm run test:carriers:live -- carriers/spx-br`, with `SPX_BR_TRACKING_NUMBER` and optionally
`SPX_BR_UNKNOWN_NUMBER` set outside the repository.
