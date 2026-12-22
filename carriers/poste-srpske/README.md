# Pošte Srpske

Pošte Srpske, Preduzeće za poštanski saobraćaj Republike Srpske a.d. Banja Luka, is the public
postal operator of Republika Srpska in Bosnia and Herzegovina. It carries letters, parcels and
express items at home and abroad.

## How it works

1. `direct`: one `POST https://www.postesrpske.com/track/tracktraceEN.php` with `prbr={number}`, as the
   English form `tracktracel.html` sends it, with no cookie, token or CAPTCHA. The server draws the answer
   into the page.
2. `retry`: one more request when the first fails to reach the page or hangs. The first gets half of the budget.

## Notes

- The page names the number it answered for in its heading, which must be the number asked.
- A found item gets a table of rows, oldest first. A `domestic` row comes from the Bosnian posts' shared
  records and keeps its wall clock in `local_time`, as the page gives no zone. A `gtt` row comes from the
  UPU's global track and trace and states its offset, which `time` keeps. When both record one scan, the
  page shows the domestic row and notes the international one beside it; the note is not read.
- The adapter reads the wordings the page has shown into their stages (`statuses.json`) and others by the
  shared wording rules. Each row keeps its event code in `provider_code`.
- The office's postcode ends the place; the UPU code of an office of exchange is dropped.
- An item nothing is known about comes back with HTTP 502 and two notices: the international service has no
  data, and no events are available. That page alone is not found; any other 502 is an outage, and another
  notice is inconclusive.

## Limitations

- The tracker also shows the other Bosnian posts' scans: each domestic row marks its operator (`PS` for Pošte
  Srpske, `BH` for BH Pošta), and an international row names it. Recognition claims an item only when one of
  Pošte Srpske's offices or exchanges scanned it.
- A row saying the item was returned to its sender is the office sending it back: that row and the ones after it
  are a return on its way, and only a delivery after it makes the item returned.
- No delivery estimate, weight, service or proof of delivery.

## Numbers

The tracker follows domestic and international items by their 13-character UPU S10 numbers, items from
abroad under the sending post's number. [BH Pošta](../bh-posta/README.md) and
[Hrvatska pošta Mostar](../hp-mostar/README.md) also issue S10 numbers ending in `BA`, so the suffix does not
name the operator: detection keeps its generic postal answer, and a low S10 rule lets recognition ask Pošte
Srpske as well as BH Pošta about these items. The adapter takes S10 numbers of any post with a valid check
digit.

## Links

The form posts the number, so no address opens one item.

## Testing

Set `POSTE_SRPSKE_TRACKING_NUMBER` outside the repository for a found item and run
`npm run test:carriers:live -- carriers/poste-srpske`. The not-found check asks an invented number, or
`POSTE_SRPSKE_UNKNOWN_NUMBER` when set.
