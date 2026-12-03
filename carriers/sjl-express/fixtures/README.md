# SJL Express fixtures

- `found.json` and `found-own.json` are synthetic, in the two layouts the tracking page's script reads: the line
  carrier's rows (`Type` 1: `Context`, `City`, `Time`) and SJL's own (`Type` 0: `content`, `createTime`).
  `found.json` also holds another number's entry, a repeated row and an empty one.
- `not-found.json` is the tracker's live answer, in English, for an invented number in the page's example layout.
- `refused.json` is the tracker's live answer to a spent code.
- `captcha-83316.svg` is a picture code the tracker served; its text spells 83316.
