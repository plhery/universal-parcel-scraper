# Carrier coverage by tracking source

Track123 is asked through a courier's own public page, one carrier at a time. A reference noted
"Track123 courier page" is a public number asked there. Only carriers whose page returned
history are asked ([couriers.ts](track123/couriers.ts)), and the lookup order below shows
Track123's place for each. See [retrieval and limitations](track123/README.md).

Ordertracker is asked only about the carriers whose feeds were checked
([feeds.ts](ordertracker/feeds.ts)). Its results are in [the benchmark](../benchmark/README.md),
and the lookup order below shows its place. See [retrieval and limitations](ordertracker/README.md).

[coverage.json](coverage.json) is the evidence provider order follows: what each provider
returned for references of a carrier. Most comparison references were private numbers, which
are not kept, so this table cannot be rerun as is. The README's figures come from
[the benchmark](../benchmark/README.md), which runs public numbers and keeps every answer;
its answers are references here too, noted "Benchmark number", which `npm run generate`
rewrites.
Provider results come from separate lookups on the same comparison reference;
unverified cells have no established result.
A direct sample names an alternative when that reference is outside the adapter's scope or
no longer available.

Qatar Post's guest app route follows inbound S10 mail under the sending post's identifier.
It is a destination-post handoff candidate, subject to direct confirmation; that evidence does
not change issuer detection or make a provider's carrier hint a recognition candidate.

When replacing a comparison reference, rerun the adapter and every provider on the same
replacement. Keep other references as routing evidence. Adapter availability and successful
comparison lookups are separate counts.

The DHL references include Express shipments outside the dedicated DHL Paket adapter's
scope. Their public sources are in [the number corpus](../carriers/dhl/numbers.json).

OMGO is outside the comparison cohort: the providers are unverified for it.

Emile is outside it too. Ship24 had no history for its references, UPU does not take the
format, and 17TRACK and Postal Ninja are unverified for it.

FAN Courier International is outside it as well. Postal Ninja returns its history under the
name "FAN Courier", which for a number of its shape names FAN Courier International; the
other providers are unverified for it.

## Reading the table

A check mark means scan history came back. The number beside it counts projected rows,
partial histories included. Translations, repeated reports and postal exchange-office rows
can raise that count without adding progress. A summary alone, a challenge or a failed
identity check does not count as history. A negative on an expired reference says nothing
about current coverage. "Subscribers only" marks a carrier a provider keeps for its
subscribers: no anonymous lookup can answer, so routing leaves that provider out whatever it
returned before.

Postal Ninja's counts include scans with no zone. It places a scan on its service's clock
where that is established and otherwise borrows a zone as a guess
([Parsing](postal-ninja/README.md#parsing)), but many of its histories still have no scan a
consumer can place on a timeline. In a host's lookups its answers left no usable scan, so it
is asked after the other aggregators whatever its count, and about a carrier only when that
carrier's evidence shows its history.

<!-- GENERATED:coverage -->
| Carrier | Direct support | Direct sample | Ship24 | 17TRACK | Postal Ninja | UPU |
| --- | --- | --- | --- | --- | --- | --- |
| [DHL](../carriers/dhl/README.md) | Yes | Blocked | ✓ 10 | No history | ✓ 14 | ✓ 1 |
| [DHL Express](../carriers/dhl-express/README.md) | Yes | ✓ 23 | ✓ 23 | Unverified | Unverified | N/A |
| [UPS](../carriers/ups/README.md) | Yes | ✓ 11 | Subscribers only | ✓ 11 | ✓ 11 | N/A |
| [FedEx](../carriers/fedex/README.md) | Yes | ✓ 14, intermittent | ✓ 14 | ✓ 14 | ✓ 14 | N/A |
| [USPS](../carriers/usps/README.md) | Yes | ✓ 11 | No history | ✓ 11 | No history | N/A |
| [Amazon Logistics](../carriers/amazon-logistics/README.md) | Link only | Not tested | No history | No history | No history | N/A |
| [Amazon Shipping](../carriers/amazon-shipping/README.md) | Yes | ✓ 12 | ✓ 12 | No history | ✓ 12 | N/A |
| [Royal Mail](../carriers/royal-mail/README.md) | Yes (local Chromium) | ✓ 8 | Subscribers only | No history | ✓ 4 | No history |
| [Swiss Post](../carriers/swiss-post/README.md) | Yes | ✓ 8 | ✓ 8 | ✓ 8 | No history | N/A |
| [La Poste / Colissimo](../carriers/la-poste/README.md) | Yes | ✓ 15 | ✓ 11, partial | ✓ 14 | ✓ 26 | No history |
| [DPD Switzerland](../carriers/dpd/README.md) | Yes (Switzerland; optional postcode) | ✓ 4 | ✓ 1, partial | ✓ 4 | ✓ 4 | N/A |
| [DHL eCommerce](../carriers/dhl-ecommerce/README.md) | Yes | ✓ 16 | ✓ 11, partial | No history | ✓ 34 | N/A |
| [AliExpress / Cainiao](../carriers/aliexpress/README.md) | Yes | ✓ 17 | No history | ✓ 17 | ✓ 17 | N/A |
| [China Post](../carriers/china-post/README.md) | Yes (newest three scans) | Unverified; alternate ✓ 4, partial | ✓ 1, partial | ✓ 39 | ✓ 17 | ✓ 1 |
| [EMS](../carriers/ems/README.md) | Yes | ✓ 7 | ✓ 6 | ✓ 24 | ✓ 6 | ✓ 6 |
| [SF Express](../carriers/sf-express/README.md) | Yes | ✓ 22 | Subscribers only | ✓ 27 | No history | N/A |
| [GLS](../carriers/gls-de/README.md) | Yes (postcode; optional for Track IDs) | Not tested (postcode) | No history | No history | No history | N/A |
| [GLS France](../carriers/gls-fr/README.md) | Yes | No history | No history | No history | No history | N/A |
| [GLS Switzerland](../carriers/gls-ch/README.md) | Yes (postcode) | Unverified | Unverified | Unverified | Unverified | N/A |
| [Hermes Germany](../carriers/hermes-de/README.md) | Yes | No history | No history | No history | No history | N/A |
| [Evri International](../carriers/evri/README.md) | Yes (international) | ✓ 20 | No history | No history | No history | N/A |
| [Chronopost](../carriers/chronopost/README.md) | Yes (via La Poste) | No history | No history | No history | No history | No history |
| [Mondial Relay](../carriers/mondial-relay/README.md) | Yes (postcode for short numbers) | No history | No history | No history | No history | N/A |
| [InPost](../carriers/inpost/README.md) | Yes | ✓ 9 | ✓ 9 | ✓ 8 | No history | N/A |
| [PostNL](../carriers/spring-gds/README.md) | Yes | ✓ 16 | ✓ 16 | No history | ✓ 16, partial | No history |
| [Canada Post](../carriers/canada-post/README.md) | Yes | No history; alternate ✓ 11 | ✓ 12 | ✓ 25 | Error | ✓ 1 |
| [Australia Post](../carriers/australia-post/README.md) | Yes | ✓ 12 | No history | No history | ✓ 12, partial | N/A |
| [Japan Post](../carriers/japan-post/README.md) | Yes | ✓ 13 | ✓ 13, partial | ✓ 27 | ✓ 28, partial | ✓ 1 |
| [India Post](../carriers/india-post/README.md) | Yes | ✓ 21 | ✓ 21, partial | ✓ 21 | No history | No history |
| [Poste Italiane](../carriers/poste-italiane/README.md) | Yes | No history | No history | No history | No history | N/A |
| [Correos Spain](../carriers/correos-spain/README.md) | Yes | ✓ 12 | Error | ✓ 12 | No history | N/A |
| [bpost](../carriers/bpost/README.md) | Yes | ✓ 11 | No history | No history | No history | N/A |
| [Austrian Post](../carriers/austrian-post/README.md) | Yes | ✓ 9 | ✓ 9, partial | ✓ 9 | ✓ 9 | N/A |
| [PostNord](../carriers/postnord/README.md) | Yes | ✓ 6 | ✓ 6, partial | ✓ 6 | ✓ 7 | No history |
| [TNT](../carriers/tnt/README.md) | Yes | No history; alternate ✓ 1 | No history | No history | No history | N/A |
| [Aramex](../carriers/aramex/README.md) | Yes | ✓ 16 | No history | No history | ✓ 16 | N/A |
| [YunExpress](../carriers/yunexpress/README.md) | Yes (browser) | ✓ 23 | ✓ 14 | ✓ 14 | ✓ 15 | N/A |
| [4PX](../carriers/four-px/README.md) | Yes | ✓ 26 | ✓ 25 | ✓ 26 | ✓ 26 | N/A |
| [Yanwen](../carriers/yanwen/README.md) | Yes | ✓ 29 | ✓ 1, partial | ✓ 29 | No history | No history |
| [J&T Express](../carriers/j-and-t/README.md) | Yes (Indonesia) | Out of scope (Philippines); alternate ✓ 11 | No history | No history | No history | N/A |
| [JD Logistics](../carriers/jd-logistics/README.md) | Yes (international) | Unverified | Unverified | Unverified | Refused | N/A |
| [ZTO Express](../carriers/zto/README.md) | Yes (browser; partial history) | Not tested | Unverified | Unverified | Unverified | N/A |
| [YTO Express](../carriers/yto/README.md) | Yes (China domestic) | ✓ 30 | Error | ✓ 20 | No history | N/A |
| [Yunda Express](../carriers/yunda/README.md) | Yes (China domestic) | Unverified; alternate ✓ 2 | Unverified | Unverified | Unverified | N/A |
| [STO Express](../carriers/sto/README.md) | Yes (China domestic) | Unverified; alternate ✓ 11 | Unverified | Unverified | Unverified | N/A |
| [Yamato Transport](../carriers/yamato/README.md) | Yes | ✓ 7 (yearless dates) | Error | No history | No history | N/A |
| [Correios Brazil](../carriers/correios-br/README.md) | Yes (local OCR) | ✓ 8 | ✓ 8 | ✓ 8 | Error | No history |
| [Singapore Post](../carriers/singapore-post/README.md) | Yes | ✓ 9 | ✓ 4, partial | ✓ 18 | ✓ 11 | ✓ 4 |
| [Hongkong Post](../carriers/hongkong-post/README.md) | Yes (latest status) | Unverified; alternate summary only | ✓ 26 | ✓ 17, partial | ✓ 35 | No history |
| [Korea Post](../carriers/korea-post/README.md) | Yes (international) | ✓ 20 | ✓ 36 | ✓ 28 | ✓ 27 | ✓ 1 |
| [Planzer](../carriers/planzer/README.md) | Yes | ✓ 4 | No history | No history | No history | N/A |
| [Quickpac](../carriers/quickpac/README.md) | Yes (via Planzer) | No history | No history | No history | No history | N/A |
| [DPD France](../carriers/dpd-fr/README.md) | Yes | ✓ 10 | ✓ 10, partial | No history | No history | N/A |
| [Parcelforce Worldwide](../carriers/parcelforce/README.md) | Yes (via Royal Mail; local Chromium) | Not tested | No history | No history | ✓ 3 | No history |
| [Purolator](../carriers/purolator/README.md) | Yes | ✓ 12, intermittent | No history | ✓ 12 | Refused | N/A |
| [OnTrac](../carriers/ontrac/README.md) | Yes | ✓ 14 | No history | No history | ✓ 14 | N/A |
| [Delhivery](../carriers/delhivery/README.md) | Yes | ✓ 2, partial (one undated scan and a status snapshot) | No history | No history | No history | N/A |
| [Blue Dart](../carriers/blue-dart/README.md) | Yes | ✓ 15 | No history | No history | No history | N/A |
| [DTDC](../carriers/dtdc/README.md) | Yes | ✓ 9 | No history | No history | No history | N/A |
| [Ninja Van](../carriers/ninja-van/README.md) | Yes (Malaysia NLMY) | No history; alternate ✓ 5 | No history | No history | No history | N/A |
| [Packeta](../carriers/packeta/README.md) | Yes | ✓ 6 | ✓ 11 | No history | ✓ 12 | N/A |
| [Poczta Polska](../carriers/poczta-polska/README.md) | Yes | ✓ 5 | ✓ 10 | ✓ 21 | ✓ 18 | ✓ 6 |
| [Bring](../carriers/bring-posten/README.md) | Yes | ✓ 12 | ✓ 12 | ✓ 19 | ✓ 16 | ✓ 3 |
| [Posti](../carriers/posti/README.md) | Yes | Unverified | Unverified | Unverified | Unverified | N/A |
| [An Post](../carriers/an-post/README.md) | Yes (Irish S10 numbers) | Unverified; alternate ✓ 13 | ✓ 4 | ✓ 4 | ✓ 4 | No history |
| [CTT Portugal](../carriers/ctt/README.md) | Yes | ✓ 4 | ✓ 4 | ✓ 5 | ✓ 3 | ✓ 2 |
| [CTT Express](../carriers/ctt-express/README.md) | Yes | ✓ 5 | ✓ 5 | ✓ 4 | ✓ 6 | N/A |
| [BRT](../carriers/brt/README.md) | Yes | ✓ 9 | No history | No history | ✓ 5 | N/A |
| [SEUR](../carriers/seur/README.md) | Yes | No history; alternate ✓ 6 | No history | ✓ 4 | ✓ 4 | N/A |
| [Correos Express](../carriers/correos-express/README.md) | Yes | ✓ 9 | ✓ 9 | No history | No history | N/A |
| [MRW](../carriers/mrw/README.md) | Yes | ✓ 14 | ✓ 14 | No history | ✓ 14 | N/A |
| [NACEX](../carriers/nacex/README.md) | Yes | ✓ 13 | Refused | Refused | Refused | N/A |
| [Colis Privé](../carriers/colis-prive/README.md) | Yes (postcode) | Not tested (postcode) | No history | No history | No history | N/A |
| [Relais Colis](../carriers/relais-colis/README.md) | Yes | ✓ 4 | No history | No history | Refused | N/A |
| [Paack](../carriers/paack/README.md) | Yes (postcode; PK numbers via Evri) | Not tested (postcode) | No history | No history | No history | N/A |
| [Asendia](../carriers/asendia/README.md) | Yes (Asendia USA and UK) | ✓ 5 | ✓ 2, partial | Error | ✓ 3, partial | ✓ 2 |
| [Landmark Global](../carriers/landmark-global/README.md) | Yes | ✓ 14 | ✓ 14 | No history | ✓ 21 | N/A |
| [NZ Post](../carriers/nz-post/README.md) | Yes | ✓ 16 | ✓ 20 | ✓ 16 | ✓ 20 | ✓ 4 |
| [Pos Malaysia](../carriers/pos-malaysia/README.md) | Yes | ✓ 2 | Error | ✓ 2 | No history | No history |
| [Thailand Post](../carriers/thailand-post/README.md) | Yes | ✓ 8 | ✓ 8 | No history | ✓ 8 | No history |
| [Ukrposhta](../carriers/ukrposhta/README.md) | Yes | ✓ 22; alternate ✓ 14 | ✓ 30 | ✓ 45 | ✓ 33 | Error |
| [Estafeta](../carriers/estafeta/README.md) | Yes | ✓ 4 | No history | No history | No history | N/A |
| [Correos de Chile](../carriers/correos-chile/README.md) | Yes | No history; alternate ✓ 1 | No history | ✓ 13 | No history | No history |
| [The Courier Guy](../carriers/the-courier-guy/README.md) | Yes | ✓ 14; alternate ✓ 13 | No history | No history | Refused | N/A |
| [GEODIS](../carriers/geodis/README.md) | Yes | Summary only | No history | ✓ 4, partial | ✓ 2 | N/A |
| [Dachser](../carriers/dachser/README.md) | Yes (tracking link) | Not tested (link) | No history | No history | No history | N/A |
| [Old Dominion](../carriers/old-dominion/README.md) | Yes (local Chromium) | Unverified; alternate ✓ 18, intermittent | Unverified | Unverified | Unverified | N/A |
| [Swiss Post Cargo](../carriers/swiss-post-cargo/README.md) | Yes | Unverified | Unverified | Unverified | Unverified | N/A |
| [PostLogistics](../carriers/postlogistics/README.md) | Yes | Unverified | Unverified | Unverified | Unverified | N/A |
| [Hermes Einrichtungs Service](../carriers/hermes/README.md) | Yes | ✓ 10 | No history | No history | No history | N/A |
| [Heppner](../carriers/heppner/README.md) | Yes (postcode) | Not tested (postcode) | No history | No history | Refused | N/A |
| [Ciblex](../carriers/ciblex/README.md) | Yes | ✓ 7 | No history | No history | No history | N/A |
| [C Chez Vous](../carriers/c-chez-vous/README.md) | Yes | No history | No history | No history | Refused | N/A |
| [Colisweb](../carriers/colisweb/README.md) | Yes | ✓ 2 | Wrong carrier | No history | Refused | N/A |
| [Delivengo](../carriers/delivengo/README.md) | Yes (via La Poste) | No history | No history | No history | No history | No history |
| [UniUni](../carriers/uniuni/README.md) | Yes | ✓ 6 | ✓ 6 | ✓ 6 | ✓ 21 | N/A |
| [SpeedX](../carriers/speedx/README.md) | Yes | ✓ 2 | No history | ✓ 2 | No history | N/A |
| [GOFO Express](../carriers/gofo/README.md) | Yes | ✓ 14 | ✓ 14 | ✓ 14 | ✓ 14 | N/A |
| [Ecoscooting](../carriers/ecoscooting/README.md) | Yes | ✓ 6 | ✓ 6, partial | No history | ✓ 22 | N/A |
| [TIPSA](../carriers/tipsa/README.md) | Yes | ✓ 13 | No history | No history | No history | N/A |
| [Canpar](../carriers/canpar/README.md) | Yes | ✓ 11 | No history | No history | ✓ 11 | N/A |
| [DPD Germany](../carriers/dpd-de/README.md) | Yes (Germany; optional postcode) | ✓ 4 | Unverified | Unverified | Unverified | N/A |
| [DPD UK](../carriers/dpd-uk/README.md) | Yes (UK parcel numbers) | ✓ 7 | Unverified | Unverified | Unverified | N/A |
| [Evri UK](../carriers/evri-uk/README.md) | Yes (local Chromium) | ✓ 6 | Unverified | Unverified | Unverified | N/A |
| [SpeedPAK](../carriers/speedpak/README.md) | Yes | ✓ 14 | Unverified | Unverified | Unverified | N/A |
| [Intelcom / Dragonfly](../carriers/intelcom/README.md) | Yes (Canada) | Not found; alternate ✓ 6 | Unverified | Unverified | Unverified | N/A |
| [Ekart](../carriers/ekart/README.md) | Yes (ecommerce) | ✓ 1 | Unverified | Unverified | Unverified | N/A |
| [Xpressbees](../carriers/xpressbees/README.md) | Yes | Alternative ✓ 42 | Unverified | Unverified | Unverified | N/A |
| [LBC Express](../carriers/lbc-express/README.md) | Yes (local Chromium) | Unverified; alternate ✓ 6 | Unverified | Unverified | Unverified | N/A |
| [Loggi](../carriers/loggi/README.md) | Yes (browser) | Blocked | No history | ✓ 10 | Unverified | N/A |
| [Nova Poshta (Ukraine)](../carriers/nova-poshta/README.md) | Yes (Ukraine) | ✓ 10 | Unverified | Unverified | Unverified | N/A |
| [SPX Express Philippines](../carriers/spx-ph/README.md) | Yes (Philippines) | ✓ 10 | Unverified | Unverified | Unverified | N/A |
| [CNE Express](../carriers/cne/README.md) | Yes | ✓ 9 | Unverified | Unverified | Unverified | N/A |
| [Sagawa Express](../carriers/sagawa/README.md) | Yes (status only) | Unverified; alternate summary only | Unverified | Unverified | Unverified | N/A |
| [Spee-Dee](../carriers/spee-dee/README.md) | Yes | Unverified; alternate ✓ 5 | Unverified | Unverified | Unverified | N/A |
| [GOFO France](../carriers/gofo-fr/README.md) | Yes | ✓ 7 | No history | No history | No history | N/A |
| [DHL eCommerce UK](../carriers/dhl-ecommerce-uk/README.md) | Yes | ✓ 4 | ✓ 4 | ✓ 4 | No history | N/A |
| [DHL eCommerce Netherlands](../carriers/dhl-ecommerce-nl/README.md) | Yes | ✓ 50 | ✓ 39 | ✓ 49 | ✓ 49 | N/A |
| [DHL eCommerce Iberia](../carriers/dhl-ecommerce-es/README.md) | Yes | ✓ 10, partial | ✓ 11 | ✓ 11 | No history | No history |
| [DPD Poland](../carriers/dpd-pl/README.md) | Yes | ✓ 8, partial | ✓ 1, partial | ✓ 8 | ✓ 5 | N/A |
| [DHL eCommerce Poland](../carriers/dhl-ecommerce-pl/README.md) | Yes | Summary only | ✓ 12 | ✓ 12 | No history | N/A |
| [SunYou](../carriers/sunyou/README.md) | Yes | No history | No history | No history | No history | N/A |
| [Omniva](../carriers/omniva/README.md) | Yes | No adapter | ✓ 1 | No history | Undated | No history |
| [GLS Italy](../carriers/gls-it/README.md) | Yes | No adapter | ✓ 10 | ✓ 11 | No history | N/A |
| [GLS Spain](../carriers/gls-es/README.md) | Yes | No adapter | No history | No history | No history | N/A |
| [Speedy](../carriers/speedy/README.md) | Yes | No adapter | No history | No history | No history | N/A |
| [FAN Courier](../carriers/fan-courier/README.md) | Yes | No adapter | No history | No history | No history | N/A |
| [Sameday](../carriers/sameday/README.md) | Yes | No adapter | No history | No history | Undated | N/A |
| [Yurtiçi Kargo](../carriers/yurtici-kargo/README.md) | Yes | ✓ 2 | No history | No history | No history | N/A |
<!-- /GENERATED:coverage -->

<!-- GENERATED:lookup-order -->
| Source | Carriers with history | Full | Partial | Only source |
| --- | ---: | ---: | ---: | ---: |
| Ship24 | 64 | 23 | 41 | 1 |
| 17TRACK | 77 | 54 | 23 | 12 |
| Postal Ninja | 58 | 22 | 36 | 4 |

Providers joined by a dot have equally full history for the carrier and share its numbers; an arrow leads to those asked when they have none. With Postal Ninja enabled, a number no carrier is named for uses Ship24 · 17TRACK → Postal Ninja. A carrier without its own order uses Ship24 · 17TRACK. These carriers have their own:

| Carrier | Order |
| --- | --- |
| DHL | Ship24 · 17TRACK · Track123 → Postal Ninja |
| DHL Express | Ship24 · 17TRACK · Track123 |
| UPS | Ordertracker · 17TRACK · Track123 → Postal Ninja |
| FedEx | Ordertracker · Track123 → Ship24 · 17TRACK → Postal Ninja |
| USPS | 17TRACK → Ordertracker → Ship24 |
| Amazon Shipping | Ship24 → 17TRACK → Postal Ninja |
| Royal Mail | Postal Ninja |
| Swiss Post | Ship24 · 17TRACK → Postal Ninja |
| La Poste / Colissimo | Ordertracker · 17TRACK → Ship24 · Track123 → Postal Ninja |
| DPD Switzerland | 17TRACK → Ship24 → Postal Ninja |
| DHL eCommerce | Ship24 · 17TRACK → Postal Ninja |
| AliExpress / Cainiao | 17TRACK · Track123 → Ship24 → Postal Ninja |
| China Post | 17TRACK · Track123 → Ship24 → Postal Ninja |
| EMS | 17TRACK → Ship24 → Postal Ninja |
| SF Express | 17TRACK |
| GLS | Ship24 · 17TRACK → Postal Ninja |
| GLS France | 17TRACK → Ship24 → Postal Ninja |
| Hermes Germany | Ship24 · 17TRACK → Postal Ninja |
| Evri International | Track123 → Ship24 · 17TRACK |
| Chronopost | Ordertracker · 17TRACK → Ship24 |
| Mondial Relay | Ship24 |
| InPost | Ship24 → 17TRACK |
| PostNL | Ship24 → 17TRACK → Postal Ninja |
| Canada Post | Ordertracker → Ship24 · 17TRACK · Track123 |
| Australia Post | Ship24 → 17TRACK → Postal Ninja |
| Japan Post | 17TRACK · Track123 → Ship24 → Postal Ninja |
| India Post | 17TRACK → Ship24 |
| Poste Italiane | Ship24 · 17TRACK · Track123 → Postal Ninja |
| Correos Spain | 17TRACK · Track123 → Ship24 → Postal Ninja |
| bpost | 17TRACK → Ship24 |
| Austrian Post | 17TRACK → Ship24 → Postal Ninja |
| PostNord | 17TRACK → Ship24 → Postal Ninja |
| Aramex | Ship24 · 17TRACK → Postal Ninja |
| YunExpress | Ship24 · 17TRACK · Track123 → Postal Ninja |
| 4PX | 17TRACK → Ship24 → Postal Ninja |
| Yanwen | 17TRACK → Ship24 |
| Yamato Transport | 17TRACK → Ship24 |
| Correios Brazil | 17TRACK → Ship24 → Postal Ninja |
| Singapore Post | 17TRACK → Ship24 → Postal Ninja |
| Hongkong Post | Ship24 → 17TRACK → Postal Ninja |
| Korea Post | 17TRACK → Ship24 → Postal Ninja |
| Planzer | 17TRACK → Ship24 |
| DPD France | Track123 → Ship24 · 17TRACK |
| Parcelforce Worldwide | Ship24 · 17TRACK → Postal Ninja |
| Purolator | 17TRACK · Track123 → Ship24 |
| OnTrac | Ship24 · 17TRACK → Postal Ninja |
| Packeta | Ship24 · 17TRACK → Postal Ninja |
| Poczta Polska | 17TRACK → Ship24 → Postal Ninja |
| Bring | Ship24 · 17TRACK → Postal Ninja |
| An Post | Ship24 → 17TRACK → Postal Ninja |
| CTT Portugal | Ship24 · 17TRACK → Postal Ninja |
| CTT Express | Ship24 · 17TRACK → Postal Ninja |
| BRT | Ship24 · 17TRACK → Postal Ninja |
| SEUR | 17TRACK → Ship24 → Postal Ninja |
| Correos Express | Ship24 → 17TRACK |
| MRW | Ship24 · 17TRACK → Postal Ninja |
| Relais Colis | 17TRACK → Ship24 |
| Asendia | 17TRACK → Ship24 → Postal Ninja |
| Landmark Global | Ship24 · 17TRACK → Postal Ninja |
| NZ Post | 17TRACK → Ship24 → Postal Ninja |
| Pos Malaysia | 17TRACK → Ship24 |
| Thailand Post | Ship24 → 17TRACK → Postal Ninja |
| Ukrposhta | Ship24 · 17TRACK → Postal Ninja |
| Correos de Chile | 17TRACK → Ship24 |
| GEODIS | 17TRACK → Ship24 → Postal Ninja |
| Colisweb | 17TRACK |
| UniUni | Ship24 · 17TRACK → Postal Ninja |
| SpeedX | 17TRACK → Ship24 |
| GOFO Express | Ship24 · 17TRACK → Postal Ninja |
| Ecoscooting | Ship24 · 17TRACK → Postal Ninja |
| Canpar | Ship24 · 17TRACK → Postal Ninja |
| DPD Germany | Track123 → Ship24 · 17TRACK → Postal Ninja |
| DPD UK | Ship24 · Track123 → 17TRACK → Postal Ninja |
| Evri UK | 17TRACK → Ship24 |
| Intelcom / Dragonfly | 17TRACK → Ship24 → Postal Ninja |
| Loggi | 17TRACK → Ship24 |
| Nova Poshta (Ukraine) | 17TRACK → Ship24 → Postal Ninja |
| CNE Express | 17TRACK → Ship24 |
| GOFO France | Ship24 · 17TRACK → Postal Ninja |
| DHL eCommerce Netherlands | Ship24 · 17TRACK → Postal Ninja |
| DPD Poland | 17TRACK · Track123 → Ship24 → Postal Ninja |
| DHL eCommerce Poland | 17TRACK → Ship24 |
| SunYou | 17TRACK → Ship24 |
| Omniva | Ship24 → 17TRACK |
| GLS Italy | Ship24 · 17TRACK → Postal Ninja |
<!-- /GENERATED:lookup-order -->

## Retrieval limits

The catalog declares supported inputs and routes. Some anonymous trackers require a postcode,
capability URL, browser service or interactive verification. Dedicated adapters reject
unbound replies, wrong parcel identities and ambiguous multi-piece shipments. Unresolved
scan clocks remain local. See each [carrier README](../carriers/) for its scope and constraints.

## Method

[scripts/coverage-probe.mjs](../scripts/coverage-probe.mjs) runs adapters and providers independently
with bounded deadlines. Keep its input references outside the repository. Review grades before
writing coverage.json, including partial history, stale references, wrong carrier and refused
formats. Extra references inform provider ordering but are not averaged into the README's
comparison. Run `npm run generate` to update the tables and summary.

Juxi Express asks Ship24 and 17TRACK. 17TRACK answered nearly every Juxi check, while
Track718 found none of those parcels, and each of its tries costs a
browser read, so the plan leaves Track718 out; it answers only an explicit request. Its
[README](track718/README.md) describes the guest flow.

No provider is asked about a Flash Courier, J&T Brazil or J&T Germany parcel. Each carrier has
its own adapter, and no provider returned history for any of their parcels, though each was
asked about many. Azul Cargo Express, which has no adapter, still asks them. Nor is any asked
about an XYL-Ships parcel: they relay only the rows its route template writes, which the adapter
holds back as written ahead, so no parcel kept a row of theirs. Nor about an Onlog Express
parcel: Ship24 and 17TRACK do not list the carrier, and neither had history for a parcel Onlog
tracks. Ship24 is not asked about a GZYL parcel: it returned none of their histories, while
17TRACK answered for most of the same parcels. Nor is it asked about those of Anjun, J&T China,
J&T Mexico, JCEX, Meiteshun, Shouwu, SkyPostal, SPX Express Brazil and Xinghe Freight, which it
did not find in any of a host's many lookups, nor 17TRACK about Mondial Relay's. 17TRACK refuses
guests Royal Mail's numbers ([code 403](seventeentrack/README.md#provider-codes)), so it is not
asked about those either. This evidence is about the numbers these carriers issue. A number that
has none of their shapes was filed under the wrong carrier, and the providers are asked about it as
usual.
