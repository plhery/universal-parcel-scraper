# Places

Carriers say where a scan happened in free text: "Härkingen", "LEIPZIG - DE", "Sort centre
Chicago IL", "FRANCE". The Node-only `/places` entry point turns this text into coordinates,
or `null` when it cannot place the scan confidently.

```js
import { locatePlace, placesForEvents } from 'universal-parcel-scraper/places';

locatePlace('LEIPZIG - DE');
placesForEvents(['Härkingen', 'Zürich'], { carriers: ['swiss-post'] });
```

## How a place is chosen

- The text is split into fields and phrases, and facility words ("hub", "Paketzentrum",
  "sort centre") are dropped, with an article before one ("EL AEROPUERTO"), also when one is
  joined to its town ("TrondheimSorter"). Spanish and Catalan "del" is also read as "de el":
  "AEROPUERTO DEL PRAT" is El Prat's. What is left is matched against town names, and translations
  for larger towns ("Genf", "Cologne"). Translations are those in the town's own languages, in
  English, or in the languages of the largest carrier markets ("Londres"): another language's
  name for a town can be a word carriers print ("Pastas", Pasto in Lithuanian, is the Lithuanian
  for post). A translation of three Latin letters is left out: it
  is a code or a stray transliteration more often than a name ("Lon" for Lognes). So is
  GeoNames' transliteration of a name in another script ("Noman" is Norman in Japanese), but
  not the Chinese reading of a Chinese town's own name ("Shen Zhen"). A Spanish town also goes
  by its name without the article it begins with ("BORGES DEL CAMP"), and a Greek one with χ
  written "ch", as Greek carriers do, where GeoNames writes "kh" ("VRACHATI"), a German one
  without the kind of municipality GeoNames ends its name with ("Freiburg (Elbe) Flecken"), and a Chinese
  city of 100,000 people by its pinyin name with "shi" (city) joined to it ("shenzhenshi"),
  unless a town has that name (Huangshi). Translations
  include old names, so nothing confirming it, only a city's of 100,000 people places a town
  (Trenton was "Mill Hill"). A town found by a translation keeps the carrier's words for its own
  name: "Asuncion del Paraguay" is "Asuncion". Words in capitals or small letters alone give
  the town's own name instead ("KOELN" is Köln), and so do words in another script than the
  Latin ("Москва" is Moscow). Each half of a bilingual name counts
  ("Biel/Bienne"), but not a direction that halves a district's ("Neustadt/Süd").
- A town is looked up at the start or the end of a name, and between other words when it is
  a city of 100,000 people where the parcel is ("Example Reading Station Lockers"), or
  something else in the text confirms it. Nothing after a linking word such as "am", "bei",
  "sur" or "nad" is looked up as a town on its own: "Bernau bei Berlin" is not in Berlin. A
  letter and a full stop after the first word are read as the linking words they abbreviate:
  "Frankfurt a.d. Oder" is Frankfurt an der Oder, "Weil a. Rhein" Weil am Rhein, but the
  letters of an initialism are not: "C.O. RIO DE MOURO" is in Rio de Mouro. A linking word that
  opens a town's own name stays with it ("DES MOINES IA"). "St" and "Ste" are also read as Saint
  and Sainte, "Ft" and "Mt" as Fort and Mount: "ST QUENTIN FALLAVIER" is Saint-Quentin-Fallavier.
  A saint's title other words follow is not a town of its own: "SAN FDO. DE H." is no San in
  Mali.
- A longer place name is the place it names, not a town that shares a word of it, when it
  is a town where the text or the parcel is, or a city and the shorter name names no town
  there: "Cartagena de Indias" is in Colombia, "Santiago de Compostela" in Spain, but
  "East London MC" on a British parcel is in London. A town within 50 km of the longer name
  may still be the one meant ("NEW DELHI"). Elsewhere, a town nothing but a country confirms
  is no word of a longer name some town has, unless it is a city of 100,000 people where the
  text or the parcel is: "Mill Hill Post Office" is not in Hill. Nor is a word among others the
  town abroad it matches, in a country no other scan, the destination or the carriers put the
  parcel in, below 500,000 people: "Forest Road Post Office" is not in Forest, Belgium. Another scan of the same
  name confirms nothing: "BOUTIQUE CANDIE", a Belgian shop, is not in Candia however often the parcel is scanned there.
  A shop that takes parcels has no town of its own in its name: a "BAR VITERBO" and a "High Street Post
  Office" are in Viterbo or Street only when the town scanned before or after
  them, which is no shop, lies within 100 km. A state, a province or a postcode in the text is enough too.
  In Italy the words that say what kind of shop it is name no town ("STAZIONE DI SERVIZIO" is not Stazione).
- A country after the last dash is taken off, as DHL Express prints it ("BENIN CITY -
  NIGERIA", "AMSTERDAM - NETHERLANDS, THE"). Georgia stays: it is also a US state. After a comma it
  is the state on a parcel in the United States and not in Georgia ("Norcross, Georgia").
- Chinese, Japanese and Korean names match in their own script. "广东省深圳市" is read as
  a province followed by a city, and a county-level city after its prefecture's city, in
  the same province, is where the scan is: "浙江省金华市义乌市" is Yiwu, and so is a town
  (镇, 乡) after its city. The province and the city can go without their words
  ("福建泉州晋江市" is Jinjiang), and Ürümqi and Qiqihar by their first character at a site's start
  ("乌市转运中心"). China's counties, county-level cities, districts and prefectures go by the Chinese
  names GeoNames gives the division, at its seat ("肃宁县", "黔南布依族苗族自治州"), and all but
  the districts without the word too: "和平" begins shops' names everywhere. A town's name can
  start a facility's ("义乌转运中心"), also when GeoNames names the city with its word for
  city alone ("安阳市"), and can follow "中国" before Hong Kong, Macau or Taiwan, a store
  owner's possessive ("菜鸟的杭州…店") or a carrier's name ("顺丰无锡…"); a word for a facility
  or a part of town ("中心", "新城") names no town. Latin letters next to such script are a
  word: "Changsha市". GeoNames keeps Chinese names for towns of China, Japan and Korea alone,
  so `hubs.json` names the foreign cities and airports Chinese scans give in Chinese. A depot
  named in Japanese ("営業所", or a word in kana) is in no other country, unless it names a
  world city. A site whose Chinese name places nothing is placed by the English after it in brackets, a country's
  code opening it naming the town's country ("…航空站点（BE Liege …）").
- Korea Post opens an office's name with its city's letters, no country's on its parcels: "SL.SANGROK W.C"
  is in Seoul, "BS" is Busan and "IC" Incheon. Without the dot, they are the country's on a parcel that may be
  in it ("BS NASSAU").
- Japan Post joins the part of a town an office serves to the town's name: "KAWASAKIHIGASHI,
  KANAGAWA" is in Kawasaki.
- A town of a country written in Cyrillic, Greek or Thai also matches by its names in
  that script, however small ("Тюмень", "ΑΘΗΝΑ", "เชียงใหม่"). Thai's vowel and tone marks are part of its words.
  Thai joins the word for a district to its name, and the word for a province's own town: "อำเภอเมืองสมุทรสาคร" is Samut Sakhon.
- A country also goes by its Chinese or Japanese name ("日本"), Taiwan as Chinese posts write
  it, as part of China ("中国台湾") or in its formal characters ("臺灣"), and a few others as
  Chunghwa Post does ("英國及北愛爾蘭").
- A smaller town in the same region that ends the part of the text a city begins, within
  30 km of the city, is the carrier's site there: "TORINO MONCALIERI (999)" is in Moncalieri.
  So is one the city follows alone in brackets, within 100 km: "Kerpen (Köln)" is in Kerpen.
  Towns a slash joins are neighbours: a town on either side with one of its country within 30 km
  on the other is confirmed by it, however small, so "Halle / Landsberg" is the hub at
  Landsberg near Halle (Saale), not Halle in Belgium.
- A town named whole with what follows it in brackets is that town, in a country the text
  names, however small: "Frankfurt (Oder)", and "Neustadt (Holstein)" for Neustadt in
  Holstein, with a linking word between the two ("in", "an der", "am", "bei"). Neither part
  then names another town ("Essen (Oldenburg)" is not Essen).
  An airport the text names there comes first ("PARIS ORLY"). A hyphen makes the two one name,
  a quarter of the city ("Zürich-Mülligen"), and so does a regional border between them.
- Bigger towns win, and context breaks ties: a country written in the text, a state,
  province or canton, by code or by name ("STERLING - Virginia - USA", "CURITIBA - PR", an
  Australian state's three letters in title case as "Ipswich, Qld"), a
  Swiss postcode, then the countries of neighbouring scans, the parcel's destination and
  its carriers' countries. `placesForEvents` reads those from the catalog for the carrier
  ids in `carriers`: the countries a carrier delivers in, unless they are more than six, and
  the country of its clock. `carrierCountries` adds countries by code.
- Towns of one name in one country, more than 50 km apart and neither twice the other's size,
  are told apart by the scans around them: Royal Mail's "Kennington DO" between London's
  scans is in London, by Ashford in Kent. Alone, the scan gets no place. So are two towns a
  hyphen joins, more than 50 km apart in one state: USPS names some sites after two towns
  ("EXAMPLE-SAMPLE ST DISTRIBUTION CENTER"), and the site can be in either.
- In the United States, Canada, Australia and Brazil, a scan's stated offset tells towns of
  one name apart, when another of the parcel's towns there keeps its own, different offset:
  "Lincoln" at -04:00 after Boston is not in Nebraska. The town whose state keeps that offset
  nearest the scans around it wins. A state split between zones keeps either, so Florida's
  Panhandle keeps Central time; a carrier that states one offset everywhere tells nothing.
  A town whose state or postcode the text writes is in that state whatever the offset ("HOUSTON,
  TX 77002" at the East Coast's). At the end of a history, a world city far larger than its namesake is
  the one meant when only its clock agrees with the scan's: a last "AMSTERDAM" at +01:00 is not in New
  York State.
  A scan without an offset there takes its town's: Central west of the Apalachicola River,
  except Gulf County south of the Intracoastal Waterway, as 49 CFR 71.5 draws the line, and
  along the county lines it names, Eastern in eastern Tennessee and Central in western Kentucky
  and in Indiana's north-western and south-western corners.
  In Amazonas, a town west of the line from Tabatinga to Porto Acre, which divides the state
  in the tz database, keeps Acre's offset (`America/Eirunepe`), and one east of it Manaus's.
- Context does not outweigh a city of a million people, or a town of 100,000 ten times the
  size of the namesake context picks, when it lies nearer the way between the scans around
  it: "Warsaw" between Lviv and New York is in Poland.
- A state, province or canton written after the town holds: "Earth City, MO" is not Earth
  in Texas, and "MONTERREY, NL", with a Mexican state's code as US freight carriers print it,
  is not in Newfoundland on a parcel that may be in Mexico. After a town the reader does not know, the place is the state's country with the
  code in `region` ("EXAMPLE TOWN, AZ, US", or "EXAMPLE TOWN, AZ" on a parcel in the US), so
  the scan keeps the state's clock. A code that is also a country's names the state unless the
  parcel may be in that country: "EXAMPLE TOWN, CO" on a parcel in the US, Canada or Mexico is in
  Colorado, and "EXAMPLE TOWN, MG" or "EXAMPLE TOWN - AM" on a parcel to Brazil is in Minas Gerais
  or Amazonas, not Madagascar or Armenia. "EXAMPLE TOWN, CA" there is in California when the parcel's other scans write their
  towns' states ("DENVER, CO", "OTTAWA, ON") and none places a town in Canada by the country's code.
  So is a smaller Canadian town's name there ("VERNON, CA" beside "DENVER, CO"), at its namesake
  in California where the reader knows one, unless another scan places the parcel in Canada.
  "ONTARIO, CA" is the province on a parcel in Canada, or beside a scan in Canada, and the city in California
  otherwise, also on a parcel to Canada where the scans beside it are in the US. The other way round, "RICHMOND,CA" on a parcel to Canada whose other scans write
  "VANCOUVER,CA" is in British Columbia, unless one of them is in the United States. Another written
  with "CA" is there only by a city of 100,000 people that Canada has no town of: OCK's "RICHMOND CA" beside
  "KENNEDY CA" and "TORONTO CA" is in British Columbia, beside "LOS ANGELES CA" in California.
- A country's code after a town, in two letters or three, holds a town of that name there: "ROTTERDAM, NL" on a parcel to
  the United States, which has no such state, or to Canada, whose NL has no city of the name, and "Amsterdam, NLD" is not
  in New York State. Letters that are an airport's as well ("INDIANAPOLIS, IND") say nothing where that country has no such town.
- A state's code before its town is read on a parcel to the United States: "MO, Saint Louis" is not
  in Macao, and a town the reader does not know leaves the state ("CA, EXAMPLE TOWN" in California), unless the
  parcel may be in the other country. A ZIP code in 006, 007 or 009 after "PR" is Puerto Rico's and one in 008 after "VI" the
  Virgin Islands', whatever countries have a town of that name.
- A state or province written alone by its code ("WA", "VIC, AU", "SA AUSTRALIA") is in the
  first country the parcel is likely in that has it, before the country, town or airport its
  letters also name (Saudi Arabia, Vic in Spain, Tashkent). The place is that country's and `region` holds the
  code. Letters that are also a country's keep naming it on a parcel through that country, and
  where another scan names a country by its code alone: Meest's "NL" beside its "US" is the
  Netherlands, not Newfoundland. A code alone for the state's own country ("AU" beside "SA")
  keeps the state. A US or Mexican state whose code is also a country's ("CA", "AZ", "DE",
  "SO") is the state only on a parcel nothing puts outside its country, or on a parcel to that
  country whose nearest scans before and after it place towns there ("NE" between "OMAHA, NE"
  and "DUBUQUE, IA" is Nebraska, not Niger), unless a scan places the parcel in the country of
  those letters. At either end of the history, the scan beside it must write that state.
- iMile Brazil's centres hold their state's code, "RDC-BA1": Brazil, with that `region`. Its centres, transit
  points and stations ("CDC-GU", "TP IMN", "DS VAR") are in the towns `imile-brazil.json` gives, from its public map, on its
  parcels in Brazil, and so are its drop-off points by the prefix of their town ("Drop LUZ 1" is São Paulo's, not Luz in Minas
  Gerais). A prefix that two towns share places only the points the map names.
- A town another scan of the parcel writes with its state or postcode ("HOLCOMB, MS 38940") is the
  one a scan names alone ("HOLCOMB"), unless the scans write two towns of that name.
- A forwarder based in China or Hong Kong writes some of its cities by two letters that are also
  a country's code: on its parcels "SH" alone or "SH, CN" is Shanghai, not Saint Helena, and "SZ"
  Shenzhen, not Eswatini (also "BJ", "TJ", "CD" and "SY"), unless the parcel goes to that country.
  A few carriers' own letters for a city are read on their parcels alone ("QZ", Quanzhou on SPX's
  Brazilian line).
- Two letters after the town are a country when a town of that name is there ("MONTE CARLO
  MC"), or when the parcel is. Otherwise they may be a province or an office: "PINEROLO
  (TO)" is in the province of Turin, not Tonga, and Royal Mail's "Norwich MC" is a mail
  centre, not Monaco. A depot's number in brackets can follow the code ("Vilvoorde - BE
  (depot 0001)"). The town's own province settles it, then a town of that name where the
  parcel is, then, for a code no comma or bracket sets apart, any town of that name. A code
  that is also a US state or a Swiss canton only favours its country's towns, after a comma
  or in brackets alike ("Bad Bevensen, DE", "Bad Bevensen (DE)"), unless the text also names
  that country or a region of it in words: "Example Town, HOLLAND, NL" is in the Netherlands,
  not Holland in Michigan, and "Luxembourg, LU" is the city. After a town the reader does not
  know, it is the country on a parcel there and in no country with a state of those letters:
  "Example Hub, SK" on a parcel to Slovakia is not in Saskatchewan. Alone, between empty fields
  (",,,DE"), the code is the country, but on DHL eCommerce Poland's parcels, which write towns, only one the parcel
  is known to be in ("ML" is not Mali). With no town at all, a
  code in brackets or after a space is no country on a parcel known to be elsewhere, and the
  scan gets no place, unless the parcel's other scans write their towns' countries so: "EXAMPLE
  TOWN LV" beside "DUIVEN NL" is in Latvia. MC and DO after a name that is no town of Monaco or
  the Dominican Republic are Royal Mail's, on any carrier's parcel, even one a reply says is
  bound there: its mail centre or a British town of that name, else the United Kingdom for a name with a British region in it
  ("Mid Wales MC"), else no place. On a parcel in Britain or carried by Royal Mail, such a name is not placed in a
  third country either: "Castle Example DO" on a parcel from the United States is not in Castle there.
  A delivery office is in a town its name holds whole, or opens before a part of the town ("Bradford South DO"),
  not in one word of a longer name ("Wear Valley DO" is not in Valley) nor in a country it opens with ("Ireland
  Wood DO"). `hubs.json` holds the offices the gazetteer misses or misplaces, by their whole names.
- A field with only facility words and a country's name ("DPD GERMANY DE"), or its "-ian"
  word ("Latvian sorting center"), places that country, when the text's code or the parcel
  puts the parcel there. A country's name with a depot's number in brackets, as BRT names a
  partner's depot abroad ("SPAIN (12)"), is that country. So is a DPD partner's network that BRT and DPD
  write in Italian, and BRT also by its code, before a depot's number ("DPD-GE-SPAGNA (194)"), and Chronopost's, "CHR-…",
  is in France; one that names several countries ("DPD-ROV-EST EUROPA") is none, and an import depot
  ("DPD-IMPORT VERONA") is in Italy. DPD France writes a partner's depot as its country in French and its
  town ("ALLEMAGNE / Lübbenau/Spreewald (03222)"): the town in that country, or the country alone.
- CTT's office number and its kind before a site's name ("123456 - (PL) C.O. VILLAVERDE") are no
  place: the name after them is read.
- byt and shengao write a country with its clock's offset instead of a place ("CN+08:00"): that country.
- Posti opens a site abroad with its country's code between dashes ("-LT-Kaunas"): the town in
  that country, or the country alone ("-EE-SmartPosti Estonia").
- A country's name alone in the first of several fields ("China, Sorting Center") is that
  country, not a town under 100,000 people named after it in the parcel's countries: JS
  Express's warehouses on a parcel to the United States are no China in Maine. A state written
  after the name keeps the town ("China, ME"). A part of China by a point of the compass, or its
  mainland, is China too ("South China Transit Center"), except before a state ("East China, MI").
  China after a place in Hong Kong or Macao leaves it there ("Hongkong International Airport - China").
- A country before the postcode that closes the text is the text's country, as one that ends it is:
  "Example Town, Bulgaria, 0000" is in Bulgaria. A code that is a state's or a province's too
  ("CA", "NL") is not read so, nor "Georgia".
- A country's code that opens the text, before a town or a region of that country in title case,
  is that country: SF Express's "CN Guangdong Province Yanbu Distribution Center" is not in
  Yanbu, Saudi Arabia.
- A US military post office ("Fpo, AE", "APO AP 96001") names a region of the US armed
  forces, not a country: AE there is not the Emirates, and the base can be anywhere in the
  region. The scan gets no place, and `trackingPlace` and `trackingLocationCountry` give it
  no country.
- `trackingPlace` and `trackingLocationCountry` read two capital letters after a town against
  what is known of the scan: the country a gazetteer placed its town in, and the countries the
  parcel may be in (origin, destination, carriers' home countries, the scans around it). A code
  of one of their ISO 3166-2 regions is that region's country ("BENTIVOGLIO (BO)" on a parcel in
  Italy, "CURITIBA - PR" in Brazil, "Hebron, KY" in the US), written as that country's
  addresses write it: Italian provinces in brackets, Brazilian states after a dash, slash or
  comma, US, Canadian and Australian states after a comma, dash or in brackets, Swiss cantons
  also after a space. The town's own country settles any form. Other countries' regions do not
  count: "Shenzhen, CN" on a parcel to Spain is not in the Canaries. A code that is one of the
  parcel's countries and a region of another names neither, unless the scans on either side
  agree. Only when nothing known fits is a code after a comma or in brackets the country. With
  nothing known, a code a US, Canadian or Australian state, a Swiss canton or an Italian
  province in brackets shares names no country ("Wilmington, DE", "TORINO (TO)"). Square brackets
  set a country or a code apart as round ones do ("EXAMPLE TOWN [France]", "…, 00000, [US]").
  A full-width comma, as Chinese feeds write one ("，China"), parts a place as a comma does.
  A code alone names a country, as carriers write "DE" or "CA" alone, except an Australian
  state's as Australia's carriers print it ("NSW", "SA") on a parcel in Australia and not also
  in the country the code names: South Australia's is Saudi Arabia's.
- `trackingLocationCountries` reads a parcel's scans that way. A country's code after a comma
  or in brackets that is also a region's code of the country the scans on either side agree on
  is dropped, the town kept, when the parcel could not have flown there and back in the time
  between them (an hour's handling, 900 km/h, label points 1,000 km inside their countries).
  A country the carrier gives in a field of its own stands.
- A field that only names a region is that region: it places a town of that name only if
  the town lies in it, and otherwise places the region's country ("Guangdong Province").
  The words of a region's name are not towns elsewhere: "Cabo Delgado" is in Mozambique,
  not "Delgado" in El Salvador, nor is a region's name a small town of its country outside
  it ("Mid Wales MC" is not Wales in Yorkshire). A region the parcel's countries have wins over
  a namesake abroad. Carriers still print some regions' former names: "Distrito Federal" is
  Mexico City's on a Mexican parcel and Brasília's on a Brazilian one. A region named by points
  of the compass alone places its country only where the parcel is: Royal Mail's "South West
  Parcel Hub" is not in Cameroon. Nor is such a word in a region's name a town:
  "Noord-Holland" is not Amsterdam's quarter Noord.
- A town nothing confirms needs 15,000 people. Otherwise the scan gets no place: a wrong
  dot is worse than none. Outside the United Kingdom, India and Austrian Post's scans, postcodes only confirm
  a name, never stand in for one. A name a division's word follows ("Houjie District") is no town GeoNames
  counts no people in.
- A town only its name places, in a country nothing else puts the parcel in, is a namesake
  when it is far from the other scans: more than 6,000 km off the way between the scans
  around it that hold ("Cornwall" in Ontario between two scans in England), or, where the
  scans stop, more than 3,000 km from them and from the parcel's countries. It gets no
  place, and tells the scans around it nothing. Where the scans stop, a name no other town
  has and a city of a million people stay: nothing says the parcel did not go there.
- A place the parcel's carrier opens with its own name is its office, in a country it
  serves or the parcel is in, when it serves six countries or fewer: Estafeta's "Estafeta
  Valencia" is no town in Spain or Venezuela. Without such a town, the scan gets no place.
- India Post ends an office's name with its PIN code, and abbreviates some names past
  reading ("KOL AP TMO 700052"). Text that names no town, not even one nothing confirms, is
  placed in the PIN's town from `pincodes.json` when the scan or the parcel is in India. A
  foreign airport code ("Office - FRA …") names an office of exchange abroad: its PIN is the
  Indian office's, and places nothing.
- USPS places some scans only at a ZIP Code ("ZIP Code 60600", or the code twice,
  "60600,60600", on a parcel that may be in the US). Its first three digits name
  an area, placed from `zipcodes.json` in the town that holds most of the area's codes. An
  area many towns share places nothing.
- A place given only by a British postcode, alone, before its country or after words that name no
  town ("SW1A 1AA", "Example Post Office, SW1A 1AA"), is at the postcode's district, the part before the
  space, from `gb-postcodes.json`, under the name of the district's town. A US ZIP Code before its
  country ("60600, US") is read like USPS's. Four digits alone on Austrian Post's scans, or after "PLZ", are an
  Austrian postcode, at its area's middle under the name of its town (`at-postcodes.json`), unless the parcel may be in
  another country whose postcodes have four digits.
- A town more than 100 km from the British postcode or the Indian PIN code that ends the text is a namesake:
  "Example Hill Post Office, PO14 1AA" is by Fareham, not in Hill, by Bristol, and "Salem SO 700001" in Kolkata.
- Text that names only a country gets that country, marked `country`, so the map shades
  the country instead of pinning a town. A DHL operation followed only by a country name
  also places that country; the carrier's name alone supplies no country. A country name
  followed only by facility words is a city of that name of 100,000 people or more, on a
  parcel in the city's country and not in the named one: GIG Logistics' "BENIN HUB" is in
  Benin City.
- A state's official name ("Kingdom of Saudi Arabia", "KOREA, REPUBLIC OF") names its
  country, unless two states share the short name, as the Koreas and the Chinas do. ISO 3166's
  names for those that do ("CONGO, THE DEMOCRATIC REPUBLIC OF THE") name their country when they are the
  whole location. An official name that names no country places nothing, so "Hellenic Republic" is not in
  Republic, Missouri; a town before it is still read.

## Scans filed away from the parcel

An office can file a scan where the parcel is not. DHL Express updates the customs clearance
at the destination's office while the parcel is still being sorted at the origin, and a
delivering carrier registers a parcel in its own country before the parcel has left. Given each
scan's stage and time (`stages` and `times`), `placesForEvents` gives such a scan no place, so a
map does not send the parcel there and back. The scan keeps its text.

The scans that handle the parcel in a town say where it is. A scan of paperwork (`registered`,
`pending` or `customs`), or one that names only a country, is away when:

- it lies more than 300 km off the way between the handling scans before and after it,
  measured from a country's nearest town;
- the parcel would have had to fly faster than 1,000 km/h, give or take two hours, between it
  and the handling scan before or after it. Clocks without an offset prove nothing;
- the handling scans around it are in other countries, and the parcel only comes to its
  country later. Before the first handling scan, only in the country the parcel ends in: any
  other can be where it started. For a scan that registers the parcel, handling scans that name only
  their country count too: a label made in New Jersey between two scans in China. In the
  destination's country such a scan is away without a later one there: the parcel is on its way;
- it registers the parcel (`registered` or `pending`) in a country it names alone, after the
  parcel was handled elsewhere and before it was handled there;
- it registers, in the country the parcel ends in, a parcel one of whose `carriers` is based in China, before
  scans that name no place: YWE's hub in Texas records Yanwen's parcels before Yanwen has them;
- it registers the parcel in its destination's country, `destinationCountry`, where no scan has handled it yet, and
  the parcel comes from abroad: a scan handled or registered it in another country, or a carrier based in China
  registered it without a place. The first carrier's copy of that announcement, at its second and place, goes with
  it. Without a destination, or alone, an announcement keeps its place: the parcel can start there.

A country between two handling scans abroad can be the way through: a Hong Kong hub between
Shenzhen and Leipzig stays.

A notice can also carry the stage of a step on the way: DHL Express's "Clearance event" in Mexico
City between two scans in Leipzig. When a plane could not have made the journey the handling scans
tell, the longest run of them it could have made says where the parcel was. Crossing a border counts
for more than another scan in the same country, and starting in the destination's country, or leaving
it, for less, so that several notices there do not outweigh one scan at the origin. A handling scan
outside that run is away when it lies more than 300 km off the way between the two around it, or
when it comes before the run, in a country the run only reaches later. Any other keeps its place:
its clock is wrong, not its town. Before that, a scan between two of one town, in a country the
parcel did not start in, is away when a plane could not have gone there and back in the time between
them, the two hours counted once: "Customs clearance status updated" in Paris half an hour after the
pickup in Istanbul and two before the departure from there. So is a lone one more than 1,000 km away, in
another country, between two of one town within three days, when the parcel reaches that country later: no
parcel flies out, back and out again. A lone scan that names only such a country, or the destination's, between two
of one other country less than a week apart, is a notice too: Canada's customs approves the data of a parcel that
is still in China.

With a town or without one, a lone scan is a notice as well between two of one other country more than 1,000 km from there, less
than three days apart (a week beyond 3,000 km):

- the parcel comes to its country later, or ends there and the scan isn't the courier's: import customs opened in
  Chicago while the parcel waits in Shenzhen, or DHL's announcement in Berlin;
- it is the country the parcel left, which has since moved on in the other one or been there for three days: a
  provider's copy of the departure from Miami, after the scans in São Paulo and Campinas.

A clearance is away between two handling scans of one other country that far and less than a week apart, and in a
country the parcel had left once it has reached its destination.

The gazetteer loads once per process, from the packaged asset. `preloadPlaces()` loads it
ahead of the first lookup. Results are cached in memory; consumers decide whether to
persist them or serve a parcel when place resolution fails.

## Collection points

`pointPlace(point, { countries })` is the town of a collection point, by its name and address on lines
of their own: "Tabac Exemple\n1 Rue Exemple\n63300 THIERS" is in Thiers. The scan that says a parcel
waits there often names the depot it left, or the country alone. It gives `null` rather than a town another can be meant by:

- A postcode tells the town from its namesakes: `postcode-areas.json` says where the postcodes that
  start alike are, and the town has to be there. A postcode that starts like none of a country's is
  another country's, and no other word of the address is read for the town once one led nowhere.
- The countries given are the likely ones, or the address ends with its own. A postcode can fit any of them, an
  address without one only the first, and two that both have such a town give none: give one country where it is known.
  Two letters at the end are no country where addresses close with a state or a province ("Vitória, ES").
- Without a postcode the town must be the only one of its name in the country, hamlets fifty times
  smaller than a city aside. A province that closes the address after its town ("Ripollet, Barcelona") is not the
  town, nor is one written before it ("İstanbul, Gebze").
- `EVERY_LOCALITY` lists the countries whose every postal locality the gazetteer has. Elsewhere a village can
  share the name of a town, so the town needs 5,000 people beside a postcode or a province, and 20,000 without, or
  where `postcode-areas.json` has no area (Greece, Kazakhstan) or a rough one (`ROUGH_AREAS`: many postcodes of
  Russia and Ukraine are misplaced in the source).
- A Chinese address gives none: it starts with the province and city, and its scans name them too.

## Clocks

`placeTimeZone` gives the zone a place keeps its clock on: its country's, or in a country of
several zones, its state's or region's (the US, Canada, Mexico, Brazil, Russia, Australia, Indonesia
and a few more) or the zone whose principal place in the tz database's `zone.tab` lies nearest. A place that names only such a
country takes the zone most of its people live on, or its state's when `region` names one.
`splitRegionTownZone(country, region, town)` gives a town's clock in a state part of which keeps
another, for an adapter that knows the state and town but not the place (Florida's Panhandle
keeps Central time), and null elsewhere. `airportTimeZone` reads an airport its code
names, alone ("AMS"), with an airport word ("JFK Airport") or with its country ("BNE, AU"): a
bare code the parcel's way does not bear out places nothing, but it tells a forwarder's clock.

`dateLocalClocks(carrier, result)` dates the scans a carrier gives on a wall clock in no stated
zone (`local_time`). The zone comes from the scan's place, read with the scans around it; a scan
filed away from the parcel is on the clock of the office that filed it, which it lends to no other
scan; a scan at GLS's gateway abroad ("US ORD gateway") is on GLS's clock, Central European time,
iMile's in Brazil, Mexico, Australia and New Zealand are on the one clock it writes each country's on, and
BRT's at a depot of DPD Portugal on Italy's;
a registration in a country where the carrier does not work, the parcel's destination when it
is known, is the carrier that delivers there recording the parcel ahead of it, and lends its clock to the paperwork beside it but to no scan that handles
the parcel, nor to paperwork such a scan separates from it, as the line's own label after its pickup: a line from China copies DHL's record of the sender's data before the parcel leaves; else from the leg the parcel was on: the last scan before it with a zone of its own (a town, a state,
a country of one clock or an airport), or once a scan since says the parcel landed or reached its
destination (a flight that took off and awaits its arrival has not; an arrival or a pickup at the port of
destination has, and in Russian a scan of or in the destination country, but not one sent to it), or is a customs scan after the
export's clearance or the parcel's departure to the destination country, the next one after, so later scans do not move it (but for China Post's landing, which a later airline departure shows to be a stop on the way), or with none, the destination's
clock, unless the last one is on a clock the destination keeps. A scan out for delivery takes the
next one after when that one ends the round, delivered, tried or left at a pickup point: COPE's place-less "loaded
for delivery" in Perth follows a pickup in Melbourne nine days before. With none before, it is the next
one, unless the parcel lands on the way there or that scan is its landing from another country; else from the parcel's
destination, when the carrier delivers there; else from the carrier's home clock: its catalog
zone, or with UTC there, its first country's. A country of several clocks named alone, as a place
or as the destination, keeps the carrier's home clock when it is one of them: GLS US's place-less
scans read on Pacific time, not on the Eastern time most of the US keeps. The scan keeps `local_time` and gains `time`,
`time_zone` and `time_zone_basis` (`place`, `neighbour`, `destination` or `carrier`). Given the read
time, `dateLocalClocks(carrier, result, readAt)` leaves a scan its wall clock alone when the zone
would date it more than a few minutes after the read: that zone is not the scan's clock. A scan its zone would date
more than two hours after its platform wrote it down (`written_at`, which the Hualei trackers give) is on the carrier's
home clock instead, when that one fits, and so are the others that zone dates after they were written: a Chinese
forwarder's staff note the landing in New York on Beijing's. Less than two hours alone moves none, since USPS gives some
scans that far ahead. Node lookups
through `trackCarrier()` and `createTracker()` apply it to a carrier's own answer at the time of the
read. Scans dated by their
day alone keep it; `carrierHomeZone(carrier, result)` gives the home clock a host can start
such a day on.

A deduced zone can be wrong near a border between zones, or for a carrier that keeps one clock
everywhere. A zone the carrier states, or one learned by comparing its clocks with copies that
carry an instant, belongs in its adapter, which then dates the scan itself.

## Lost letters

A carrier can relay a town with an accented letter lost to the replacement character (U+FFFD),
as Hermes does for some of its French partner's depots. `restoreLostLetters(result)` fills each
lost letter in a scan's "Town, Country" place, and wherever the wording repeats that town, from
the one spelling of a town of that country that fits: inside a word in the case of the letters
beside it, starting one in the town's own. A gap two spellings fit (Münster and Munster) stays.
Node lookups through `trackCarrier()` and `createTracker()` apply it to a carrier's own answer.

## Facilities

Some carriers say exactly where a scan happened, and the town's centre can be kilometres off:
Swiss Post's "Zürich Briefzentrum" is in Mülligen.

- `facilities.json` places sorting centres by the six-digit site number that ends Swiss Post's
  scan text in its former tracker and in relays ("Zürich Briefzentrum 801050"), whichever source
  relayed the scan. Swiss Post's own tracker now ends the name with the facility's postcode instead. The text
  must also start with the site's town. The place keeps the town as its name; a distinct facility name is returned as `site`.
  Only sites seen in scans are listed, each with the
  OpenStreetMap element its point comes from. The first four digits are often not a
  postcode (8920 and 8520, the Urdorf and Frauenfeld parcel centres, are none), so unknown
  sites stay on their town.
- A scan that names an airport is placed at it, when the airport is within 60 km of the
  town: by its code in brackets ("Frankfurt Airport (FRA)"), by a word of its name that is
  neither the town nor the country ("LONDON-HEATHROW"), by the words of its name together
  ("Chicago O Hare"), by a part of the text that is its name and no town's
  ("LONDON - GATWICK"), or as the town's one airport when the text says airport ("LIEGE AIRPORT"). The
  city an airport serves is no word of its name ("Seoul Gimpo" is Gimpo), and an airport
  named after its town alone has none. A country's name beside an airport's words is the airport of the one city
  that has the country's name ("Hong Kong International Airport"). A part with an airport word that names an airport or
  its town places the scan there up to 150 km out ("Narita Airport, Tokyo"). With an airport
  word, the words of one airport's name that no town has place it alone ("O Hare Airport"),
  when they are two words or six letters. The place keeps the town as its name and returns
  the airport as `site`.
- The airport of a code takes the name of the city it serves where it lies in another town: "PVG" is
  Shanghai, not Pudong.
- A code with an airport word ("JFK Airport") or the airport's country or state ("BNE, AU")
  is that airport, whatever town elsewhere has its letters, unless a town of 100,000 people
  in that country has them ("POA, BR" is Poá). An operator in brackets does not change that
  ("MUC(DE-POST), DE"), nor does the code written twice, for the airport and its city ("LAX,LAX,US").
- A code and the word hub or warehouse ("LAX HUB", "EWR-HUB", "ATL Warehouse 30300", with the site's ZIP Code), as lines from
  China name their US gateways, is that airport when the parcel is known to be in the airport's country, before any town with
  its letters ("ORD HUB" is O'Hare, not Ord in Nebraska). So are a code after the
  word sorting ("Sorting JFK") and the second code of "EWR_BOS Warehouse", which follows the gateway's. Elsewhere it places nothing:
  Skroutz's Greek "SLM HUB" is not at Salamanca. SwiftX's hubs and warehouses whose address its job posts give are rows of
  `hubs.json`: in their towns, sometimes far from the airport ("LAX HUB" is in Eastvale), on SwiftX's parcels and on those in
  the United States of the lines that copy its scans.
- An airport's code between its country's and the word gateway ("US ORD gateway"), as GLS's line
  from the United States names where it leaves, is that airport on any parcel.
- A bare code ("ZRH") places nothing alone: three letters are too often something else.
  Among a parcel's scans it is the airport when the way bears it out: the airport is in a
  country of the parcel or of the scans around it, within 300 km of one of them, or no more
  than 3,000 km off the way between them, or between the scan before and the destination (a
  hub such as Doha between China and Europe). A town of 100,000 people keeps its letters
  ("POA" is Poá). The code of one of the great cargo airports the module lists ("AMS", "DOH")
  is its airport with nothing around it too, and up to 7,000 km off the way (Singapore, between
  China and Europe). Otherwise the code is no town nothing else confirms ("CAN" is no Çan in
  Turkey).
- An air cargo tracker, an airline's or its sales agent's, names each station by its airport
  code, and its scans are the legs of the waybill's flights. Where every scan of such a carrier
  that names a place is a bare code, a code whose leg arrives at or leaves an airport in a
  country the parcel is known to be in, such as the airline's hub, is its airport: Turkish
  Cargo's "YYZ" before "IST" on a parcel to India is Toronto's. Other carriers' codes can be
  their depots', so the rule keeps to the carriers the module lists.
- A country's three-letter code alone ("ITA") is that country, when the parcel is there.
  Elsewhere it is no town nothing else confirms: "ITA" is not Itá in Paraguay.
- A UPU office of exchange ("DEFRAA": a country's two letters, an airport's code, an office
  letter) is in the town of the airport its code names, when the airport is in that
  country. The country's name can follow the code, as bpost writes it ("BEBRUA Belgium").
  Some codes name a UN/LOCODE location no airport of the country has; the offices seen in
  scans are listed by that location's name ("FRROIC" is at Roissy-en-France), as are those
  named by a city's code rather than an airport's ("USCHIA" is Chicago's). A code no list
  holds, or whose letters another country's airport has, is in its country when the parcel is
  known to be there and no town has its letters for a name. A result shows the town instead of
  the code (`nameExchangeOffices`), "Frankfurt am Main, DE", once its clocks are dated; a code no
  list holds stays, since other words of six letters start with a country's two ("INPOST").
  The code can come in brackets, or without the office's letter ("BELGG, DE" is Liège's office,
  on a parcel bound for Germany). Five letters are an office only where an airport or a listed
  location of that country answers to them, on a parcel in it, in brackets, before a country's
  name or code, or by a listed location ("RUPEE" is not Perm's). When they are a town's name too, only a
  parcel in that country makes them one ("CAVAN" is Cavan, not Vancouver).
- A sea freight carrier that names its ports by their UN/LOCODE alone is read by that code first, as an office of
  exchange's: "MACAS" is Casablanca on Romocean's bills. A port no list holds is in its country ("DEBRV").
- A station named by an airport's code and a number, as iMile names its Italian ones ("BLQ
  01"), is in that airport's town, when the parcel is in the airport's country. Elsewhere the
  code places nothing, not even a town whose name is its letters ("CAN 01" is not Çan). iMile's own letters
  name the town, not an airport: those reviews print ("ROM 07", "ACI 01" for Acilia, "NAP01-Local") are in that
  town, also on the lines whose parcels it delivers there, and its others are Italy on its parcels in Italy. A depot
  code of J&T Express Germany's, a state's usual letters and a number with or without "C." ("C.BAY018", "BAY018",
  Bavaria's), is Germany, with the state in `region`, on a parcel in Germany, and nothing elsewhere. Its hubs whose
  town its job posts give are rows of `hubs.json` ("Dusseldorf HUB" is in Langenfeld). GOFO's depots by their Italian
  province ("GOFO-MI") and its French partners' by department and letters ("75-ABC") are Italy or France with that code in
  `region`, on any carrier's parcel there. iMile Mexico's sites, an airport's code and a name ("TGZ-OCOSINGO FRA.DS"),
  are in the town the name gives when it lies in the airport's state or within 100 km of it ("MEX-Toluca.DS"), else in the
  airport's town, on iMile's parcels in Mexico and those of the lines it delivers for; with a code no Mexican airport has,
  they are in Mexico, unless the name is a town of one name there. Its partner depots in Australia ("MEL CSP 3", "ADL DS")
  are in the town of the airport their code names, on the same parcels there.
- A parcel's scans give a town one name, since a map would draw it twice under two. Of the spellings of a name within 50 km
  ("Bogota" and "Bogotá") and of the names of one point ("Warszawa" and "Warsaw"), it is the gazetteer's own, then the one with
  its accents and capitals, then the one more scans have.
- `hubs.json` lists hubs named after a place that is not their town ("ROISSY" is the
  Charles de Gaulle airport, not Roissy-en-Brie), with the town and airport they stand for,
  and hubs the gazetteer cannot place by name, with their point and its source: in a village
  too small for it ("SEKOCIN STARY", by Warsaw), in a district it leaves out (Royal Mail's
  "LANGLEY HWDC" by Heathrow, which would otherwise be Langley in Canada), in a town GeoNames gives no population
  (Cainiao's "Fenggang Town" is in Dongguan, not the Fenggang of Jiangxi), or under a short
  name ("TERRASSON", Mondial Relay's agency in Terrasson-Lavilledieu), in the wrong one of
  two towns ("Shatian Town" is Cainiao's warehouse in Dongguan), or named after an area
  (Royal Mail's "South Midlands MC" is in Northampton: `site` then holds the facility's
  name) or a quarter ("Charleston, NV" is in Las Vegas). USPS's centres named after a part of their state are there
  too ("SOUTHERN ME DISTRIBUTION CENTER" is in Scarborough). An area whose town no source tells is
  a point in its middle, under its own name: Chronopost's "HUB CHRONOPOST VAL D OISE", or "Co Laois".
  A longer place name that contains a hub's
  ("Beauregard-de-Terrasson", "Roissy-en-Brie") is that place. A hub with `carriers` counts only on their parcels,
  ahead of the towns of its name, which still win when the text says which one: on a DPD
  parcel "Buchs, CH" is the depot in Buchs ZH, and "Buchs SG" the town in St. Gallen. SPX
  Brazil's "ShiYan", whose wording names Shenzhen, is in Shenzhen's Shiyan, not the city in Hubei.
  MRW's "Meres (Plataforma)" is its platform in Meres, Asturias, not the town in Turkey.
  A hub marked `alone` is named only by a country's name written alone, on its carriers'
  parcels, and on those of a carrier that delivers only in the hub's country, that nothing puts
  in the named country: USPS's "JAMAICA" is its international service centre at JFK, in
  Jamaica, New York, unless the parcel goes to Jamaica. A US state written after a country's
  name makes it the US town of that name: "JAMAICA NEW YORK" is in Queens, "JAMAICA VERMONT" in
  Vermont.
  Royal Mail's mail centres named after an area ("Thames Valley MC", in Swindon, not Valley
  on Anglesey) count on Royal Mail and Parcelforce parcels, and on any parcel with MC after
  the name. China Post's exchange offices go by the initials of their Chinese names
  ("BJGJHHJ" is Beijing's 国际互换局, its international exchange office), placed at their city, and Argentina's
  by Buenos Aires' code and the mail they take ("BUE AVION", not Avion in France).
  Where a line's scans name both a site known only by its town and that town, the row holds the gazetteer's point of the
  town, so both draw one stop.
  A carrier's site named after the country it serves, without a town, is in that country on
  that carrier's parcels: Mondial Relay's "MR Pays Bas" is its Dutch network. Where that country keeps
  several clocks, `zone` holds the site's.
  A hub with a state (`admin1`) counts where the text writes that state, or no other town has the
  name: "Vernon, CA" is by Los Angeles, "Vernon, TX" the town in Texas. With `main` too, it is the town the name means
  when the text writes no other state: "Newcastle" is Newcastle upon Tyne, not Newcastle in County Down, which has the name whole.
  Depots can also be named after a village that shares its name with a town elsewhere: GLS's central hub "Neuenstein" is in
  Hesse, and "Hermsdorf", GLS's and DPD's, by the motorway junction in Thuringia, not in Berlin.
- A province written with the word ("Guangdong Province") holds the town beside it: a town of the name
  in another province is not the place.
- "Nagar" ends the name of a quarter in India: "Anna Nagar" and "A B Nagar" are not in the town of Nagar. Nor does a
  small town that opens a company's name there place its premises: "Silvassa Polymers Ltd" can stand anywhere.
- An Australian state's three letters after a town ("PINKENBA QLD"), before its postcode at most, are that
  state on a parcel in Australia: a town the gazetteer doesn't have there is in the state, not in a
  town of its name in another one.
- A carrier's own coordinates, supplied through the `points` option, move a scan
  to the facility when they are within 30 km of the town its text names. Scans with the same
  text share a point, so a carrier that places some scans of an office keeps them together.
  Where the text names no town ("SOCE"), or one only in a country nothing puts the parcel in,
  the scan is at the point, under the name of the nearest town of 15,000 people, or of any, within
  30 km in a country the parcel is in.

## Data

`node scripts/generate-places.mjs` builds `places.tsv.br`: GeoNames towns of 1,000 people
or more and first-level regions (by the local name in a country's dump where it reads one:
"Catalunya", and by the Indonesian and Dutch names of Indonesia's and the Netherlands' provinces: "Jawa Tengah", "Noord-Brabant"), the postal localities of Switzerland, Liechtenstein, their
neighbours, the Benelux and the United States, the Canadian municipalities postal areas are named after (Canada
Post still addresses Scarborough and North York, now part of Toronto), or after their parts
when no town in Canada has their name ("Lachine East"), the municipalities of
some European countries and Taiwan that no town is named after (with the older romanizations of
Taiwan's: "Ta-yuan" is Dayuan), the town seats of Guangdong and
Zhejiang, Mexican municipalities and Indonesian regencies named unlike their seats, as alternate names of the seats
("Cajeme" is Ciudad Obregón, "Grobogan" Purwodadi; a regency whose seat GeoNames doesn't mark is at its own point), Swiss and
Liechtenstein postcodes, OurAirports airports with
scheduled service, and the Natural Earth country label points in `countries.json`.
Decisions about what to include are commented in the script.
`node scripts/generate-pincodes.mjs <directory.csv>` builds `pincodes.json` from the
[All India Pincode Directory](https://www.data.gov.in/resource/all-india-pincode-directory-till-last-month)
CSV: each PIN goes to the GeoNames town of 50,000 people or more nearest its head office or
delivery offices, within 25 km, a tenfold population counting for 5 km. PINs with no such
town are left out.
`node scripts/generate-subdivisions.mjs` builds `subdivisions.json`, each country's ISO 3166-2
codes of two letters, from Unicode CLDR's subdivision validity data, former codes included.
`node scripts/generate-zipcodes.mjs` builds `zipcodes.json` from the GeoNames US postal
codes: a ZIP Code prefix goes to the town that holds most of its codes, three or more.
`node scripts/generate-gb-postcodes.mjs` builds `gb-postcodes.json` from the GeoNames GB postal
codes: each district's middle, and the largest town near it, a tenfold population counting for 5 km.
`node scripts/generate-at-postcodes.mjs` builds `at-postcodes.json`: each postcode's town from the
regulator RTR's [open data](https://www.rtr.at/rtr/service/opendata/OpenData.de.html), its point from the GeoNames AT
postal codes. A district's name after its town's ("Graz-Andritz") is left out.
`node scripts/generate-postcode-areas.mjs` builds `postcode-areas.json` from the GeoNames postal codes of
29 countries: the middle of the postcodes that share their first two digits (three in Russia and the United States), and of
those that share three where two are spread wide (four in Portugal), and how far from it the farthest lies, misplaced
ones aside.
Then run `node scripts/generate-region-towns.mjs`: the carrier catalog keeps
the towns of a few US states and Canadian provinces from it. `npm run test:generated`
checks this projection.

GeoNames data is licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)
([geonames.org](https://www.geonames.org)) and facility points come from
[OpenStreetMap](https://www.openstreetmap.org/copyright) (ODbL). Natural Earth and
[OurAirports](https://ourairports.com/data/) are public domain. Unicode CLDR data is licensed
under the [Unicode License v3](https://www.unicode.org/license.txt). The pincode directory is
published by the Department of Posts under the
[Government Open Data License - India](https://www.data.gov.in/Godl). Credits are included
in [NOTICE](../NOTICE).
