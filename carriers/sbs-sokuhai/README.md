# SBS Sokuhai

SBS Sokuhai Support (SBS即配サポート) is the SBS group's parcel delivery company in Japan. It also
carries parcels sent through convenience-store lockers, such as Mercari's エコメルカリ便. Its
[public tracker](https://www.saqura-web.com/SBS_LTRC/) is dedicated to SBS即配便 and keeps a
parcel's history for two months after collection. The adapter reads the tracker's detail page.

## How it works

1. `direct`: `GET www.saqura-web.com/SBS_LTRC/KF_5020.aspx?IraNo={number}`, without a session or
   CAPTCHA. The ASP.NET page writes every value into a read-only input: the number in `txtIraNo`,
   the parcel's status in `txtNewtype`, then four fixed steps, each with a label, a clock and an
   office: collection (`txtSyuka`, `txtShuYmd`, `txtShuShop`), arrival at the delivering depot
   (`txtArrival`, `txtArrYmd`, `txtArrShop`), out for delivery (`txtMotidasi`, `txtChiYmd`,
   `txtChiShop`) and delivery (`txtHaitatu`, `txtHaiymd`, `txtHaiShop`). A number it holds no
   history for gets the same page with HTTP 200, the steps empty and 該当する番号が見つかりません。
   as the status, read as not found.
2. `retry`: the same read once more after a request fails to reach the page or hangs. The first
   attempt gets half of the budget.

## Notes

- The page must repeat the number asked; another number is left open.
- Clocks are `MM月DD日 HH時MM分` without a year, on Tokyo's clock. Each is put in the latest year
  that does not place it more than a day after the read.
- The parcel's status gives the current stage, since a step's label says less: 持出 stands beside
  配達中です. A status the map does not know falls back to the newest staged step.
- Wordings carry no code. Statuses and step labels are mapped in [statuses.json](statuses.json);
  others fall to the shared wording rules.
- A parcel left without a signature says where in the delivery step's label, 配達(置配(玄関ドア前)): the spot is
  the delivery note.
- Offices are written in full-width letters and digits and are normalized, as ＴＭ摂津１ to TM摂津1.
- The page also gives the collecting and delivering offices' addresses and phones, which are not
  read.

## Limitations

- An expired history gets the not-found page too, so not found does not prove the parcel never
  existed.
- The found path rests on archived lookups of real parcels. No parcel within the retention window
  has been seen live; the live not-found page has the same fields.
- No expected delivery, weight, service or proof of delivery.

## Numbers

The tracker's numbers are digits, thirteen in every sample, and its search form takes up to twenty
characters. The shape is shared with other carriers, so there is no rule. The adapter takes ten to
twenty digits.

## Links

Archived lookups also use `numberms` on the detail page and `number01` on the `/SBS_LTRC/` list
page. The list's search form uses ASP.NET Web Forms state.

## Testing

Set `SBS_SOKUHAI_TRACKING_NUMBER` and optionally `SBS_SOKUHAI_UNKNOWN_NUMBER` outside the
repository and run `npm run test:carriers:live -- carriers/sbs-sokuhai`.
