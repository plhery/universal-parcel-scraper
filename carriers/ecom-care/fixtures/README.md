Replies of ECOMCARE's `GET ecom.care/api/tracking/<code>`. `not-found.json` is the live answer, HTTP 404,
for an invented code. No ECOMCARE shipment is public, so `in-transit-synthetic.json` is invented in the
layout the tracking page's script reads: `trackingCode`, `generatedAt`, `status` (`code`, `headline`,
`description`, `tone`), `route`, `eta` (`from`, `to`, `basis`, quoted transit days), `cargo`, `stages`
(`code`, `label`, `phase`, `at`), `events` (`id`, `at`, `title`, `source`) and `carrierReferences`.
