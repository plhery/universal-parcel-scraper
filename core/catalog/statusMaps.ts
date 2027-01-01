import { statusMap as dexI } from '../../carriers/dex-i/status.js';
import { statusMap as manzhouliYuanhao } from '../../carriers/manzhouli-yuanhao/status.js';
import { statusMap as ycex } from '../../carriers/ycex/status.js';
import { statusMap as jetGlobal } from '../../carriers/jet-global/status.js';
import { statusMap as srhExpress } from '../../carriers/srh-express/status.js';
import { statusMap as sdkExpress } from '../../carriers/sdk-express/status.js';
import { statusMap as sdhExpress } from '../../carriers/sdh-express/status.js';
import { statusMap as bulongguoji } from '../../carriers/bulongguoji/status.js';
import { statusMap as hhh } from '../../carriers/hhh/status.js';
import { statusMap as xsExpress } from '../../carriers/xs-express/status.js';
import { statusMap as suocang } from '../../carriers/suocang/status.js';
import { statusMap as qyun } from '../../carriers/qyun/status.js';
import { statusMap as qqwy } from '../../carriers/qqwy/status.js';
import { statusMap as hjyt } from '../../carriers/hjyt/status.js';
import { statusMap as hytd } from '../../carriers/hytd/status.js';
import { statusMap as zxsy } from '../../carriers/zxsy/status.js';
import { statusMap as hdgj } from '../../carriers/hdgj/status.js';
import { statusMap as shilianxin } from '../../carriers/shilianxin/status.js';
import { statusMap as wokexp } from '../../carriers/wokexp/status.js';
import { statusMap as jgex } from '../../carriers/jgex/status.js';
import { statusMap as edPost } from '../../carriers/ed-post/status.js';
import { statusMap as jthq } from '../../carriers/jthq/status.js';
import { statusMap as vyang } from '../../carriers/vyang/status.js';
import { statusMap as hcrd } from '../../carriers/hcrd/status.js';
import { statusMap as cescoLogistics } from '../../carriers/cesco-logistics/status.js';
import { statusMap as rosaliaExpress } from '../../carriers/rosalia-express/status.js';
import { statusMap as icasaCargo } from '../../carriers/icasa-cargo/status.js';
import { statusMap as flowProgressiveLogistics } from '../../carriers/flow-progressive-logistics/status.js';
import { statusMap as astralAviation } from '../../carriers/astral-aviation/status.js';
import { statusMap as skynetPk } from '../../carriers/skynet-pk/status.js';
import { statusMap as paqmex } from '../../carriers/paqmex/status.js';
import { statusMap as parcelninja } from '../../carriers/parcelninja/status.js';
import { statusMap as cnExpressZa } from '../../carriers/cn-express-za/status.js';
import { statusMap as cootranstame } from '../../carriers/cootranstame/status.js';
import { statusMap as ibexExpressBo } from '../../carriers/ibex-express-bo/status.js';
import { statusMap as ibuyLogistics } from '../../carriers/ibuy-logistics/status.js';
import { statusMap as wtoLogistics } from '../../carriers/wto-logistics/status.js';
import { statusMap as djouldeGroup } from '../../carriers/djoulde-group/status.js';
import { statusMap as habaTrans } from '../../carriers/haba-trans/status.js';
import { gelotraPlatformStatusMap as gelotra, statusMap as redecarga } from '../../carriers/redecarga/status.js';
import { statusMap as estelarExpress } from '../../carriers/estelar-express/status.js';
import { statusMap as paqueteriaVencedor } from '../../carriers/paqueteria-vencedor/status.js';
import { statusMap as aHartrodt } from '../../carriers/a-hartrodt/status.js';
import { statusMap as airEuropaCargo } from '../../carriers/air-europa-cargo/status.js';
import { statusMap as etihadCargo } from '../../carriers/etihad-cargo/status.js';
import { statusMap as airFranceKlmCargo } from '../../carriers/air-france-klm-cargo/status.js';
import { statusMap as airmia } from '../../carriers/airmia/status.js';
import { statusMap as wochiInternational } from '../../carriers/wochi-international/status.js';
import { statusMap as lianyuInternational } from '../../carriers/lianyu-international/status.js';
import { statusMap as airzeta } from '../../carriers/airzeta/status.js';
import { statusMap as asiafly } from '../../carriers/asiafly/status.js';
import { statusMap as asianaCargo } from '../../carriers/asiana-cargo/status.js';
import { statusMap as navlungo } from '../../carriers/navlungo/status.js';
import { statusMap as genei } from '../../carriers/genei/status.js';
import { statusMap as otsAstracon } from '../../carriers/ots-astracon/status.js';
import { statusMap as parcel2go } from '../../carriers/parcel2go/status.js';
import { statusMap as bobGo } from '../../carriers/bob-go/status.js';
import { statusMap as melhorEnvio } from '../../carriers/melhor-envio/status.js';
import { statusMap as dypaq } from '../../carriers/dypaq/status.js';
import { statusMap as navex } from '../../carriers/navex/status.js';
import { statusMap as xTrac } from '../../carriers/x-trac/status.js';
import { statusMap as bigSmart } from '../../carriers/big-smart/status.js';
import { statusMap as deliveright } from '../../carriers/deliveright/status.js';
import { statusMap as pelicanExpress } from '../../carriers/pelican-express/status.js';
import { statusMap as altexCurier } from '../../carriers/altex-curier/status.js';
import { statusMap as bmCargo } from '../../carriers/bm-cargo/status.js';
import { statusMap as cargoX } from '../../carriers/cargox/status.js';
import { statusMap as flechacarga } from '../../carriers/flechacarga/status.js';
/**
 * The carriers' status maps, asked about one scan at a time.
 *
 * The parcel app keeps the wording no carrier map staged for review, keyed by
 * carrier, provider code and normalized wording. `statusMapAnswer` tells it
 * what the map of the scraper it runs says about such a key: the stage the map
 * gives it, a gap the map leaves on purpose, or nothing. A carrier declares its
 * `statusMap` next to its map in `status.ts`; carriers without one answer
 * `unknown`. The scans the app files under the carrier `unknown` come from the
 * universal providers, whose map is the reading they give a scan
 * (`providers/status.ts`).
 */
import { statusMap as neighbourExpress } from '../../carriers/neighbour-express/status.js';
import { statusMap as theDeliveryGroup } from '../../carriers/the-delivery-group/status.js';
import { statusMap as thabitLogistics } from '../../carriers/thabit-logistics/status.js';
import { statusMap as tramaco } from '../../carriers/tramaco/status.js';
import { statusMap as tejCouriers } from '../../carriers/tej-couriers/status.js';
import { statusMap as bhPosta } from '../../carriers/bh-posta/status.js';
import { statusMap as hellmannStatus } from '../../carriers/hellmann/status.js';
import { statusMap as hellmannPl } from '../../carriers/hellmann-pl/status.js';
import { statusMap as honducorStatus } from '../../carriers/honducor/status.js';
import { statusMap as xlsFutarStatus } from '../../carriers/xls-futar/status.js';
import { statusMap as apCargo } from '../../carriers/ap-cargo/status.js';
import { statusMap as apdParcel } from '../../carriers/apd-parcel/status.js';
import { statusMap as carrybee } from '../../carriers/carrybee/status.js';
import { statusMap as huuneh } from '../../carriers/huuneh/status.js';
import { statusMap as laserLogistics } from '../../carriers/laser-logistics/status.js';
import { statusMap as puntopost } from '../../carriers/puntopost/status.js';
import { statusMap as southPost } from '../../carriers/south-post/status.js';
import { statusMap as flechaAmarilla } from '../../carriers/flecha-amarilla/status.js';
import { statusMap as forexCargoAu } from '../../carriers/forex-cargo-au/status.js';
import { statusMap as yandexDelivery } from '../../carriers/yandex-delivery/status.js';
import { statusMap as amazonOrder } from '../../carriers/amazon-order/status.js';
import { statusMap as temuOrder } from '../../carriers/temu-order/status.js';
import { statusMap as whatsShip } from '../../carriers/whatsship/status.js';
import { statusMap as costaRica } from '../../carriers/correos-costa-rica/status.js';
import { statusMap as pasarex } from '../../carriers/pasarex/status.js';
import { statusMap as onlogExpress } from '../../carriers/onlog-express/status.js';
import { statusMap as sicepat } from '../../carriers/sicepat/status.js';
import { statusMap as aneLogistics } from '../../carriers/ane-logistics/status.js';
import { statusMap as tciFreight } from '../../carriers/tci-freight/status.js';
import { statusMap as hrx } from '../../carriers/hrx/status.js';
import { statusMap as bypost } from '../../carriers/bypost/status.js';
import { statusMap as nightStarExpress } from '../../carriers/night-star-express/status.js';
import { statusMap as qtExpress } from '../../carriers/qt-express/status.js';
import { statusMap as swissconnect } from '../../carriers/swissconnect/status.js';
import { statusMap as timeMatters } from '../../carriers/time-matters/status.js';
import { statusMap as tsbEs } from '../../carriers/tsb-es/status.js';
import { statusMap as daraii } from '../../carriers/daraii/status.js';
import { statusMap as memphisCourier } from '../../carriers/memphis-courier/status.js';
import { statusMap as lion360 } from '../../carriers/360lion/status.js';
import { statusMap as xpressLogisticsLu } from '../../carriers/xpress-logistics-lu/status.js';
import { statusMap as aeropost } from '../../carriers/aeropost/status.js';
import { statusMap as westernBid } from '../../carriers/western-bid/status.js';
import { statusMap as libanpost } from '../../carriers/libanpost/status.js';
import { statusMap as libertyExpress } from '../../carriers/liberty-express/status.js';
import { statusMap as correosPanama } from '../../carriers/correos-panama/status.js';
import { statusMap as correoParaguayo } from '../../carriers/correo-paraguayo/status.js';
import { statusMap as jamaicaPost } from '../../carriers/jamaica-post/status.js';
import { statusMap as inposdom } from '../../carriers/inposdom/status.js';
import { statusMap as correosEcuador } from '../../carriers/correos-ecuador/status.js';
import { statusMap as emiratesCourierExpress } from '../../carriers/emirates-courier-express/status.js';
import { statusMap as omLogistics } from '../../carriers/om-logistics/status.js';
import { statusMap as zesExpress } from '../../carriers/zes-express/status.js';
import { statusMap as whwdt } from '../../carriers/whwdt/status.js';
import { statusMap as lerdex } from '../../carriers/lerdex/status.js';
import { statusMap as sheensync } from '../../carriers/sheensync/status.js';
import { statusMap as yuanpeng } from '../../carriers/yuanpeng/status.js';
import { statusMap as gti } from '../../carriers/gti/status.js';
import { statusMap as yji } from '../../carriers/yji/status.js';
import { statusMap as tuodatong } from '../../carriers/tuodatong/status.js';
import { statusMap as tuomeida } from '../../carriers/tuomeida/status.js';
import { statusMap as huaExpress } from '../../carriers/hua-express/status.js';
import { statusMap as rmLogistics } from '../../carriers/rm-logistics/status.js';
import { statusMap as benben } from '../../carriers/benben/status.js';
import { statusMap as sfydExpress } from '../../carriers/sfyd-express/status.js';
import { statusMap as dpdex } from '../../carriers/dpdex/status.js';
import { statusMap as doraGate } from '../../carriers/dora-gate/status.js';
import { statusMap as runforint } from '../../carriers/runforint/status.js';
import { statusMap as hgd } from '../../carriers/hgd/status.js';
import { statusMap as ywd } from '../../carriers/ywd/status.js';
import { statusMap as xingyou } from '../../carriers/xingyou/status.js';
import { statusMap as yitu } from '../../carriers/yitu/status.js';
import { statusMap as torbon } from '../../carriers/torbon/status.js';
import { statusMap as longtengus } from '../../carriers/longtengus/status.js';
import { statusMap as yijiangky } from '../../carriers/yijiangky/status.js';
import { statusMap as sengiExpress } from '../../carriers/sengi-express/status.js';
import { statusMap as seventeenFeia } from '../../carriers/17feia/status.js';
import { statusMap as seventeenPost } from '../../carriers/17post/status.js';
import { statusMap as twoGo } from '../../carriers/2go/status.js';
import { statusMap as fourSeventyTwo } from '../../carriers/4-72/status.js';
import { statusMap as fourAExpress } from '../../carriers/4a-express/status.js';
import { statusMap as fourSides } from '../../carriers/4sides/status.js';
import { statusMap as fivePost } from '../../carriers/5post/status.js';
import { statusMap as sevenHoursExpress } from '../../carriers/7hours-express/status.js';
import { statusMap as ninetynineMinutos } from '../../carriers/99minutos/status.js';
import { statusMap as a1Post } from '../../carriers/a1-post/status.js';
import { statusMap as aaaCooper } from '../../carriers/aaa-cooper/status.js';
import { statusMap as aDuiePyle } from '../../carriers/a-duie-pyle/status.js';
import { statusMap as aTuHoraExpress } from '../../carriers/a-tu-hora-express/status.js';
import { statusMap as abCourier } from '../../carriers/ab-courier/status.js';
import { statusMap as abfFreight } from '../../carriers/abf-freight/status.js';
import { statusMap as abujaErrands } from '../../carriers/abuja-errands/status.js';
import { statusMap as accufrate } from '../../carriers/accufrate/status.js';
import { statusMap as aciExpressKr } from '../../carriers/aci-express-kr/status.js';
import { statusMap as acsCourier } from '../../carriers/acs-courier/status.js';
import { statusMap as afimex } from '../../carriers/afimex/status.js';
import { statusMap as aexParaguay } from '../../carriers/aex-paraguay/status.js';
import { statusMap as aitWorldwide } from '../../carriers/ait-worldwide/status.js';
import { statusMap as airpakExpress } from '../../carriers/airpak-express/status.js';
import { statusMap as airroad } from '../../carriers/airroad/status.js';
import { statusMap as latamCargo } from '../../carriers/latam-cargo/status.js';
import { statusMap as ajex } from '../../carriers/ajex/status.js';
import { statusMap as algeriePoste } from '../../carriers/algerie-poste/status.js';
import { statusMap as aliexpress } from '../../carriers/aliexpress/status.js';
import { statusMap as allegroOne } from '../../carriers/allegro-one/status.js';
import { statusMap as alphastline } from '../../carriers/alphastline/status.js';
import { statusMap as amHomeDelivery } from '../../carriers/am-home-delivery/status.js';
import { statusMap as amalgamatedDistribution } from '../../carriers/amalgamated-distribution/status.js';
import { statusMap as amazonIn } from '../../carriers/amazon-in/status.js';
import { statusMap as amazonShipping } from '../../carriers/amazon-shipping/status.js';
import { statusMap as americanWestExpress } from '../../carriers/american-west-express/status.js';
import { statusMap as customCompanies } from '../../carriers/custom-companies/status.js';
import { statusMap as amerijet } from '../../carriers/amerijet/status.js';
import { statusMap as ampm } from '../../carriers/ampm/status.js';
import { statusMap as ancDelivers } from '../../carriers/anc-delivers/status.js';
import { statusMap as anPost } from '../../carriers/an-post/status.js';
import { statusMap as andesmarCargas } from '../../carriers/andesmar-cargas/status.js';
import { statusMap as andreani } from '../../carriers/andreani/status.js';
import { statusMap as anjun } from '../../carriers/anjun/status.js';
import { statusMap as anousith } from '../../carriers/anousith/status.js';
import { statusMap as anserx } from '../../carriers/anserx/status.js';
import { statusMap as anteraja } from '../../carriers/anteraja/status.js';
import { statusMap as apcOvernight } from '../../carriers/apc-overnight/status.js';
import { statusMap as apcPostalLogistics } from '../../carriers/apc-postal-logistics/status.js';
import { statusMap as appleExpress } from '../../carriers/apple-express/status.js';
import { statusMap as aquiline } from '../../carriers/aquiline/status.js';
import { statusMap as aqxLogistics } from '../../carriers/aqx-logistics/status.js';
import { statusMap as aramex } from '../../carriers/aramex/status.js';
import { statusMap as aramexAu } from '../../carriers/aramex-au/status.js';
import { statusMap as aramexNz } from '../../carriers/aramex-nz/status.js';
import { statusMap as arasKargo } from '../../carriers/aras-kargo/status.js';
import { statusMap as arrowXl } from '../../carriers/arrow-xl/status.js';
import { statusMap as asendia } from '../../carriers/asendia/status.js';
import { statusMap as aslTrack } from '../../carriers/asl-track/status.js';
import { statusMap as asyadExpress } from '../../carriers/asyad-express/status.js';
import { statusMap as nepalPost } from '../../carriers/nepal-post/status.js';
import { statusMap as netcoPost } from '../../carriers/netco-post/status.js';
import { statusMap as wpGround } from '../../carriers/wp-ground/status.js';
import { statusMap as logisticsSolution } from '../../carriers/logistics-solution/status.js';
import { statusMap as qatarPost } from '../../carriers/qatar-post/status.js';
import { statusMap as qlgj } from '../../carriers/qlgj/status.js';
import { statusMap as quickFort } from '../../carriers/quick-fort/status.js';
import { statusMap as russianPost } from '../../carriers/russian-post/status.js';
import { statusMap as suratKargo } from '../../carriers/surat-kargo/status.js';
import { statusMap as xiangtai } from '../../carriers/xiangtai/status.js';
import { statusMap as atlanticCourier } from '../../carriers/atlantic-courier/status.js';
import { statusMap as atsHealthcare } from '../../carriers/ats-healthcare/status.js';
import { statusMap as australiaPost } from '../../carriers/australia-post/status.js';
import { statusMap as australianRegionalXpress } from '../../carriers/australian-regional-xpress/status.js';
import { statusMap as austrianPost } from '../../carriers/austrian-post/status.js';
import { statusMap as averitt } from '../../carriers/averitt/status.js';
import { statusMap as aymakan } from '../../carriers/aymakan/status.js';
import { statusMap as azerpost } from '../../carriers/azerpost/status.js';
import { statusMap as azulCargo } from '../../carriers/azul-cargo/status.js';
import { statusMap as bangladeshPost } from '../../carriers/bangladesh-post/status.js';
import { statusMap as baridAlMaghrib } from '../../carriers/barid-al-maghrib/status.js';
import { statusMap as barq } from '../../carriers/barq/status.js';
import { statusMap as belpost } from '../../carriers/belpost/status.js';
import { statusMap as bermudaPost } from '../../carriers/bermuda-post/status.js';
import { statusMap as bestExpressMy } from '../../carriers/best-express-my/status.js';
import { statusMap as bestExpressTh } from '../../carriers/best-express-th/status.js';
import { statusMap as bestExpressVn } from '../../carriers/best-express-vn/status.js';
import { statusMap as bestfulfill } from '../../carriers/bestfulfill/status.js';
import { statusMap as bestOverniteExpress } from '../../carriers/best-overnite-express/status.js';
import { statusMap as betterTrucks } from '../../carriers/better-trucks/status.js';
import { statusMap as bexExpress } from '../../carriers/bex-express/status.js';
import { statusMap as bjsHomeDelivery } from '../../carriers/bjs-home-delivery/status.js';
import { statusMap as blackhaul } from '../../carriers/blackhaul/status.js';
import { statusMap as blitznow } from '../../carriers/blitznow/status.js';
import { statusMap as blueDart } from '../../carriers/blue-dart/status.js';
import { statusMap as blueExpress } from '../../carriers/blue-express/status.js';
import { statusMap as bluecareExpress } from '../../carriers/bluecare-express/status.js';
import { statusMap as bruneiPost } from '../../carriers/brunei-post/status.js';
import { statusMap as blueex } from '../../carriers/blueex/status.js';
import { statusMap as bluegraceLogistics } from '../../carriers/bluegrace-logistics/status.js';
import { statusMap as bombino } from '../../carriers/bombino/status.js';
import { statusMap as boothsLogistics } from '../../carriers/booths-logistics/status.js';
import { statusMap as bookurier } from '../../carriers/bookurier/status.js';
import { statusMap as borderExpress } from '../../carriers/border-express/status.js';
import { statusMap as bosta } from '../../carriers/bosta/status.js';
import { statusMap as boxNow } from '../../carriers/box-now/status.js';
import { statusMap as boxtal } from '../../carriers/boxtal/status.js';
import { statusMap as boxc } from '../../carriers/boxc/status.js';
import { statusMap as bfeExpress } from '../../carriers/bfe-express/status.js';
import { statusMap as bpost } from '../../carriers/bpost/status.js';
import { statusMap as braspress } from '../../carriers/braspress/status.js';
import { statusMap as bringPosten } from '../../carriers/bring-posten/status.js';
import { statusMap as bringerParcel } from '../../carriers/bringer-parcel/status.js';
import { statusMap as brt } from '../../carriers/brt/status.js';
import { statusMap as byt } from '../../carriers/byt/status.js';
import { statusMap as bulgarianPosts } from '../../carriers/bulgarian-posts/status.js';
import { statusMap as burdDelivery } from '../../carriers/burd-delivery/status.js';
import { statusMap as bussgods } from '../../carriers/bussgods/status.js';
import { statusMap as byhd } from '../../carriers/byhd/status.js';
import { statusMap as cChezVous } from '../../carriers/c-chez-vous/status.js';
import { statusMap as c3x } from '../../carriers/c3x/status.js';
import { statusMap as cacesa } from '../../carriers/cacesa/status.js';
import { statusMap as cambodiaPost } from '../../carriers/cambodia-post/status.js';
import { statusMap as canadaPost } from '../../carriers/canada-post/status.js';
import { statusMap as canpar } from '../../carriers/canpar/status.js';
import { statusMap as cargomini } from '../../carriers/cargomini/status.js';
import { statusMap as cargus } from '../../carriers/cargus/status.js';
import { statusMap as castleParcels } from '../../carriers/castle-parcels/status.js';
import { statusMap as castores } from '../../carriers/castores/status.js';
import { statusMap as cautcurier } from '../../carriers/cautcurier/status.js';
import { statusMap as cblLogistica } from '../../carriers/cbl-logistica/status.js';
import { statusMap as ccfs } from '../../carriers/ccfs/status.js';
import { statusMap as cdek } from '../../carriers/cdek/status.js';
import { statusMap as cdl } from '../../carriers/cdl/status.js';
import { statusMap as celeritas } from '../../carriers/celeritas/status.js';
import { statusMap as celero } from '../../carriers/celero/status.js';
import { statusMap as centex } from '../../carriers/centex/status.js';
import { statusMap as centralTransport } from '../../carriers/central-transport/status.js';
import { statusMap as ceskaPosta } from '../../carriers/ceska-posta/status.js';
import { statusMap as cevaLogistics } from '../../carriers/ceva-logistics/status.js';
import { statusMap as chazki } from '../../carriers/chazki/status.js';
import { statusMap as chilexpress } from '../../carriers/chilexpress/status.js';
import { statusMap as chinaPost } from '../../carriers/china-post/status.js';
import { statusMap as chitChats } from '../../carriers/chit-chats/status.js';
import { statusMap as chronodiali } from '../../carriers/chronodiali/status.js';
import { statusMap as chronopost } from '../../carriers/chronopost/status.js';
import { statusMap as chukou1 } from '../../carriers/chukou1/status.js';
import { statusMap as chunghwaPost } from '../../carriers/chunghwa-post/status.js';
import { statusMap as chunil } from '../../carriers/chunil/status.js';
import { statusMap as ciblex } from '../../carriers/ciblex/status.js';
import { statusMap as citilogistics } from '../../carriers/citilogistics/status.js';
import { statusMap as cityAirExpress } from '../../carriers/city-air-express/status.js';
import { statusMap as cityExpressRs } from '../../carriers/city-express-rs/status.js';
import { statusMap as citylinkExpress } from '../../carriers/citylink-express/status.js';
import { statusMap as citymail } from '../../carriers/citymail/status.js';
import { statusMap as cjLogistics } from '../../carriers/cj-logistics/status.js';
import { statusMap as cjPacket } from '../../carriers/cj-packet/status.js';
import { statusMap as closerLogistics } from '../../carriers/closer-logistics/status.js';
import { statusMap as cmtExpress } from '../../carriers/cmt-express/status.js';
import { statusMap as cne } from '../../carriers/cne/status.js';
import { statusMap as codexpress } from '../../carriers/codexpress/status.js';
import { statusMap as colisPrive } from '../../carriers/colis-prive/status.js';
import { statusMap as colisweb } from '../../carriers/colisweb/status.js';
import { statusMap as commerciveParcel } from '../../carriers/commercive-parcel/status.js';
import { statusMap as comoneExpress } from '../../carriers/comone-express/status.js';
import { statusMap as connectCouriers } from '../../carriers/connect-couriers/status.js';
import { statusMap as consegnia } from '../../carriers/consegnia/status.js';
import { statusMap as conwestLogistics } from '../../carriers/conwest-logistics/status.js';
import { statusMap as brics56 } from '../../carriers/brics56/status.js';
import { statusMap as globalExpressTz } from '../../carriers/global-express-tz/status.js';
import { statusMap as emoleExpress } from '../../carriers/emole-express/status.js';
import { statusMap as coordinadora } from '../../carriers/coordinadora/status.js';
import { statusMap as copaCourier } from '../../carriers/copa-courier/status.js';
import { statusMap as copeSensitiveFreight } from '../../carriers/cope-sensitive-freight/status.js';
import { statusMap as coretrails } from '../../carriers/coretrails/status.js';
import { statusMap as corre } from '../../carriers/corre/status.js';
import { statusMap as coship } from '../../carriers/coship/status.js';
import { statusMap as correiosBr } from '../../carriers/correios-br/status.js';
import { statusMap as correoArgentino } from '../../carriers/correo-argentino/status.js';
import { statusMap as correoUruguayo } from '../../carriers/correo-uruguayo/status.js';
import { statusMap as correosBolivia } from '../../carriers/correos-bolivia/status.js';
import { statusMap as correosChile } from '../../carriers/correos-chile/status.js';
import { statusMap as correosCuba } from '../../carriers/correos-cuba/status.js';
import { statusMap as correosDeMexico } from '../../carriers/correos-de-mexico/status.js';
import { statusMap as correosElSalvador } from '../../carriers/correos-el-salvador/status.js';
import { statusMap as correosExpress } from '../../carriers/correos-express/status.js';
import { statusMap as correosGuatemala } from '../../carriers/correos-guatemala/status.js';
import { statusMap as correosSpain } from '../../carriers/correos-spain/status.js';
import { statusMap as courierCenter } from '../../carriers/courier-center/status.js';
import { statusMap as courierIt } from '../../carriers/courier-it/status.js';
import { statusMap as couriersPlease } from '../../carriers/couriersplease/status.js';
import { statusMap as cruzDelSur } from '../../carriers/cruz-del-sur/status.js';
import { statusMap as cseRussia } from '../../carriers/cse-russia/status.js';
import { statusMap as ctmMessagerie } from '../../carriers/ctm-messagerie/status.js';
import { statusMap as cttExpress } from '../../carriers/ctt-express/status.js';
import { statusMap as helgasys } from '../../carriers/smart-cargo-express/status.js';
import { statusMap as ctt } from '../../carriers/ctt/status.js';
import { statusMap as cttyex } from '../../carriers/cttyex/status.js';
import { statusMap as cyprusPost } from '../../carriers/cyprus-post/status.js';
import { statusMap as dExpress } from '../../carriers/d-express/status.js';
import { statusMap as daiPost } from '../../carriers/dai-post/status.js';
import { statusMap as danskeFragtmaend } from '../../carriers/danske-fragtmaend/status.js';
import { statusMap as dayone } from '../../carriers/dayone/status.js';
import { statusMap as daylightTransport } from '../../carriers/daylight-transport/status.js';
import { statusMap as dayRoss } from '../../carriers/day-ross/status.js';
import { statusMap as dealersend } from '../../carriers/dealersend/status.js';
import { statusMap as daytonFreight } from '../../carriers/dayton-freight/status.js';
import { statusMap as dachser } from '../../carriers/dachser/status.js';
import { statusMap as dao } from '../../carriers/dao/status.js';
import { statusMap as datianLogistics } from '../../carriers/datian-logistics/status.js';
import { statusMap as dekunLogistics } from '../../carriers/dekun-logistics/status.js';
import { statusMap as delhivery } from '../../carriers/delhivery/status.js';
import { statusMap as deliverdirect } from '../../carriers/deliverdirect/status.js';
import { statusMap as delivro } from '../../carriers/delivro/status.js';
import { statusMap as dellin } from '../../carriers/dellin/status.js';
import { statusMap as delnext } from '../../carriers/delnext/status.js';
import { statusMap as deppon } from '../../carriers/deppon/status.js';
import { statusMap as derKurier } from '../../carriers/der-kurier/status.js';
import { statusMap as dexPk } from '../../carriers/dex-pk/status.js';
import { statusMap as dhlEcommerce } from '../../carriers/dhl-ecommerce/status.js';
import { statusMap as dhlEcommerceEs } from '../../carriers/dhl-ecommerce-es/status.js';
import { statusMap as dhlEcommerceNl } from '../../carriers/dhl-ecommerce-nl/status.js';
import { statusMap as dhlEcommercePl } from '../../carriers/dhl-ecommerce-pl/status.js';
import { statusMap as dhlEcommerceUk } from '../../carriers/dhl-ecommerce-uk/status.js';
import { statusMap as directFreightExpress } from '../../carriers/direct-freight-express/status.js';
import { statusMap as dhlExpress } from '../../carriers/dhl-express/status.js';
import { statusMap as dhlFreight } from '../../carriers/dhl-freight/status.js';
import { statusMap as dhl } from '../../carriers/dhl/status.js';
import { statusMap as dhlink } from '../../carriers/dhlink/status.js';
import { statusMap as direx } from '../../carriers/direx/status.js';
import { statusMap as dniproLlc } from '../../carriers/dnipro-llc/status.js';
import { statusMap as dobropost } from '../../carriers/dobropost/status.js';
import { statusMap as dohrnTransfer } from '../../carriers/dohrn-transfer/status.js';
import { statusMap as domainLogistics } from '../../carriers/domain-logistics/status.js';
import { statusMap as domex } from '../../carriers/domex/status.js';
import { statusMap as domexDo } from '../../carriers/domex-do/status.js';
import { statusMap as dongdu } from '../../carriers/dongdu/status.js';
import { statusMap as dpd } from '../../carriers/dpd/status.js';
import { statusMap as dpdAt } from '../../carriers/dpd-at/status.js';
import { statusMap as dpdBe } from '../../carriers/dpd-be/status.js';
import { statusMap as dpdDe } from '../../carriers/dpd-de/status.js';
import { statusMap as dpdFr } from '../../carriers/dpd-fr/status.js';
import { statusMap as dpdCn } from '../../carriers/dpd-cn/status.js';
import { statusMap as dpdHu } from '../../carriers/dpd-hu/status.js';
import { statusMap as dpdIe } from '../../carriers/dpd-ie/status.js';
import { statusMap as dpdNl } from '../../carriers/dpd-nl/status.js';
import { statusMap as dpdPl } from '../../carriers/dpd-pl/status.js';
import { statusMap as dpdPt } from '../../carriers/dpd-pt/status.js';
import { statusMap as dpdRo } from '../../carriers/dpd-ro/status.js';
import { statusMap as dpdRu } from '../../carriers/dpd-ru/status.js';
import { statusMap as dpdUk } from '../../carriers/dpd-uk/status.js';
import { statusMap as dpdZa } from '../../carriers/dpd-za/status.js';
import { statusMap as dpex } from '../../carriers/dpex/status.js';
import { statusMap as dragonStarCurier } from '../../carriers/dragon-star-curier/status.js';
import { statusMap as drop2shop } from '../../carriers/drop2shop/status.js';
import { statusMap as dropp } from '../../carriers/dropp/status.js';
import { statusMap as dsv } from '../../carriers/dsv/status.js';
import { statusMap as dtdc } from '../../carriers/dtdc/status.js';
import { statusMap as dx } from '../../carriers/dx/status.js';
import { statusMap as dynalogic } from '../../carriers/dynalogic/status.js';
import { statusMap as eCommerceInternational } from '../../carriers/e-commerce-international/status.js';
import { statusMap as earlyBird } from '../../carriers/early-bird/status.js';
import { statusMap as easyMail } from '../../carriers/easy-mail/status.js';
import { statusMap as ecmsExpress } from '../../carriers/ecms-express/status.js';
import { statusMap as ecomLogistics } from '../../carriers/ecom-logistics/status.js';
import { statusMap as ecparcel } from '../../carriers/ecparcel/status.js';
import { statusMap as econt } from '../../carriers/econt/status.js';
import { statusMap as ediExpress } from '../../carriers/edi-express/status.js';
import { statusMap as ecoscooting } from '../../carriers/ecoscooting/status.js';
import { statusMap as ecourier } from '../../carriers/ecourier/status.js';
import { statusMap as egyptPost } from '../../carriers/egypt-post/status.js';
import { statusMap as egxpress } from '../../carriers/egxpress/status.js';
import { statusMap as ekart } from '../../carriers/ekart/status.js';
import { statusMap as elta } from '../../carriers/elta/status.js';
import { statusMap as emile } from '../../carriers/emile/status.js';
import { statusMap as emiratesPost } from '../../carriers/emirates-post/status.js';
import { statusMap as ems } from '../../carriers/ems/status.js';
import { statusMap as emsVietnam } from '../../carriers/ems-vietnam/status.js';
import { statusMap as energiaTk } from '../../carriers/energia-tk/status.js';
import { statusMap as enviaColombia } from '../../carriers/envia-colombia/status.js';
import { statusMap as envialia } from '../../carriers/envialia/status.js';
import { statusMap as eparcelKr } from '../../carriers/eparcel-kr/status.js';
import { statusMap as epostGlobal } from '../../carriers/epost-global/status.js';
import { statusMap as equick } from '../../carriers/equick/status.js';
import { statusMap as estafeta } from '../../carriers/estafeta/status.js';
import { statusMap as estes } from '../../carriers/estes/status.js';
import { statusMap as estesForwarding } from '../../carriers/estes-forwarding/status.js';
import { statusMap as etomars } from '../../carriers/etomars/status.js';
import { statusMap as etsExpress } from '../../carriers/ets-express/status.js';
import { statusMap as eurodis } from '../../carriers/eurodis/status.js';
import { statusMap as euroexpressBa } from '../../carriers/euroexpress-ba/status.js';
import { statusMap as europochta } from '../../carriers/europochta/status.js';
import { statusMap as eushipments } from '../../carriers/eushipments/status.js';
import { statusMap as evdemoLojistik } from '../../carriers/evdemo-lojistik/status.js';
import { statusMap as evri } from '../../carriers/evri/status.js';
import { statusMap as evriUk } from '../../carriers/evri-uk/status.js';
import { statusMap as evropat } from '../../carriers/evropat/status.js';
import { statusMap as ewe } from '../../carriers/ewe/status.js';
import { statusMap as exelot } from '../../carriers/exelot/status.js';
import { statusMap as exlineKz } from '../../carriers/exline-kz/status.js';
import { statusMap as exmate } from '../../carriers/exmate/status.js';
import { statusMap as expressOne } from '../../carriers/express-one/status.js';
import { statusMap as expressOneBg } from '../../carriers/express-one-bg/status.js';
import { statusMap as fanCourier } from '../../carriers/fan-courier/status.js';
import { statusMap as fanzhirun } from '../../carriers/fanzhirun/status.js';
import { statusMap as qqgylSupplyChain } from '../../carriers/qqgyl-supply-chain/status.js';
import { statusMap as fanCourierInternational } from '../../carriers/fan-courier-international/status.js';
import { statusMap as fardarExpressLk } from '../../carriers/fardar-express-lk/status.js';
import { statusMap as farInternational } from '../../carriers/far-international/status.js';
import { statusMap as fastbox } from '../../carriers/fastbox/status.js';
import { statusMap as fargoCourier } from '../../carriers/fargo-courier/status.js';
import { statusMap as fargoUz } from '../../carriers/fargo-uz/status.js';
import { statusMap as fastdrop } from '../../carriers/fastdrop/status.js';
import { statusMap as fastfrate } from '../../carriers/fastfrate/status.js';
import { statusMap as fedex } from '../../carriers/fedex/status.js';
import { statusMap as fedexFreight } from '../../carriers/fedex-freight/status.js';
import { statusMap as fedexInternationalConnect } from '../../carriers/fedex-international-connect/status.js';
import { statusMap as fedexPl } from '../../carriers/fedex-pl/status.js';
import { statusMap as feima } from '../../carriers/feima/status.js';
import { statusMap as fermopoint } from '../../carriers/fermopoint/status.js';
import { statusMap as fgDelivery } from '../../carriers/fg-delivery/status.js';
import { statusMap as firstLine } from '../../carriers/first-line/status.js';
import { statusMap as flickpost } from '../../carriers/flickpost/status.js';
import { statusMap as flashExpress } from '../../carriers/flash-express/status.js';
import { statusMap as flashExpressPh } from '../../carriers/flash-express-ph/status.js';
import { statusMap as flashbirdCa } from '../../carriers/flashbird-ca/status.js';
import { statusMap as fleetex } from '../../carriers/fleetex/status.js';
import { statusMap as fleetoptics } from '../../carriers/fleetoptics/status.js';
import { statusMap as fliway } from '../../carriers/fliway/status.js';
import { statusMap as flippost } from '../../carriers/flippost/status.js';
import { statusMap as flipxpress } from '../../carriers/flipxpress/status.js';
import { statusMap as fmx } from '../../carriers/fmx/status.js';
import { statusMap as fsqh } from '../../carriers/fsqh/status.js';
import { statusMap as fourSeasonsFly } from '../../carriers/four-seasons-fly/status.js';
import { statusMap as followmont } from '../../carriers/followmont/status.js';
import { statusMap as fmTransportes } from '../../carriers/fm-transportes/status.js';
import { statusMap as forwardAir } from '../../carriers/forward-air/status.js';
import { statusMap as forzaDelivery } from '../../carriers/forza-delivery/status.js';
import { statusMap as fourPx } from '../../carriers/four-px/status.js';
import { statusMap as foxpost } from '../../carriers/foxpost/status.js';
import { statusMap as franchExpress } from '../../carriers/franch-express/status.js';
import { statusMap as fukuyama } from '../../carriers/fukuyama/status.js';
import { statusMap as fynex } from '../../carriers/fynex/status.js';
import { statusMap as gaash } from '../../carriers/gaash/status.js';
import { statusMap as garudavega } from '../../carriers/garudavega/status.js';
import { statusMap as gati } from '../../carriers/gati/status.js';
import { statusMap as gdex } from '../../carriers/gdex/status.js';
import { statusMap as gebruederWeiss } from '../../carriers/gebrueder-weiss/status.js';
import { statusMap as geis } from '../../carriers/geis/status.js';
import { statusMap as gelExpress } from '../../carriers/gel-express/status.js';
import { statusMap as geodis } from '../../carriers/geodis/status.js';
import { statusMap as geodisPl } from '../../carriers/geodis-pl/status.js';
import { statusMap as geniki } from '../../carriers/geniki-taxydromiki/status.js';
import { statusMap as gfsExpress } from '../../carriers/gfs-express/status.js';
import { statusMap as ghanaPost } from '../../carriers/ghana-post/status.js';
import { statusMap as ghn } from '../../carriers/ghn/status.js';
import { statusMap as gigLogistics } from '../../carriers/gig-logistics/status.js';
import { statusMap as globalBusinessTw } from '../../carriers/global-business-tw/status.js';
import { statusMap as gkGlobalKr } from '../../carriers/gk-global-kr/status.js';
import { statusMap as svuum } from '../../carriers/svuum/status.js';
import { statusMap as hopNhat } from '../../carriers/hop-nhat/status.js';
import { statusMap as ltlKr } from '../../carriers/ltl-kr/status.js';
import { statusMap as sutoLogistics } from '../../carriers/suto-logistics/status.js';
import { statusMap as canadaAirExpress } from '../../carriers/canada-air-express/status.js';
import { statusMap as xdExpress } from '../../carriers/xd-express/status.js';
import { statusMap as arkExpress } from '../../carriers/ark-express/status.js';
import { statusMap as zebra360 } from '../../carriers/360zebra/status.js';
import { statusMap as yfhex } from '../../carriers/yfhex/status.js';
import { statusMap as sgxpress } from '../../carriers/sgxpress/status.js';
import { statusMap as skynetFr } from '../../carriers/skynet-fr/status.js';
import { statusMap as solExpress } from '../../carriers/sol-express/status.js';
import { statusMap as suningLogistics } from '../../carriers/suning-logistics/status.js';
import { statusMap as pickupMtaani } from '../../carriers/pickup-mtaani/status.js';
import { statusMap as globalDeliveryNetwork } from '../../carriers/global-delivery-network/status.js';
import { statusMap as glsCh } from '../../carriers/gls-ch/status.js';
import { statusMap as glsNl } from '../../carriers/gls-nl/status.js';
import { statusMap as glsDe } from '../../carriers/gls-de/status.js';
import { statusMap as glsEs } from '../../carriers/gls-es/status.js';
import { statusMap as glsFr } from '../../carriers/gls-fr/status.js';
import { statusMap as glsIt } from '../../carriers/gls-it/status.js';
import { statusMap as glsUs } from '../../carriers/gls-us/status.js';
import { statusMap as glsOnline } from '../../carriers/gls-hu/status.js';
import { statusMap as goExpress } from '../../carriers/go-express/status.js';
import { statusMap as go21 } from '../../carriers/go21/status.js';
import { statusMap as globalpost } from '../../carriers/globalpost/status.js';
import { statusMap as gmsWorldwide } from '../../carriers/gms-worldwide/status.js';
import { statusMap as goLogisticsAu } from '../../carriers/go-logistics-au/status.js';
import { statusMap as lexId } from '../../carriers/lex-id/status.js';
import { statusMap as lexMy } from '../../carriers/lex-my/status.js';
import { statusMap as go4 } from '../../carriers/go4/status.js';
import { statusMap as gobolt } from '../../carriers/gobolt/status.js';
import { statusMap as gofo } from '../../carriers/gofo/status.js';
import { statusMap as gofoCa } from '../../carriers/gofo-ca/status.js';
import { statusMap as gofoEs } from '../../carriers/gofo-es/status.js';
import { statusMap as gofoFr } from '../../carriers/gofo-fr/status.js';
import { statusMap as gofoIt } from '../../carriers/gofo-it/status.js';
import { statusMap as gofoNl } from '../../carriers/gofo-nl/status.js';
import { statusMap as gogoXpress } from '../../carriers/gogo-xpress/status.js';
import { statusMap as grandSlamExpress } from '../../carriers/grand-slam-express/status.js';
import { statusMap as gruberLogistics } from '../../carriers/gruber-logistics/status.js';
import { statusMap as gsPostbox } from '../../carriers/gs-postbox/status.js';
import { statusMap as gsiExpress } from '../../carriers/gsi-express/status.js';
import { statusMap as gtaAirskip } from '../../carriers/gta-airskip/status.js';
import { statusMap as gtlGoto } from '../../carriers/gtl-goto/status.js';
import { statusMap as guatex } from '../../carriers/guatex/status.js';
import { statusMap as gzyl } from '../../carriers/gzyl/status.js';
import { statusMap as hanjin } from '../../carriers/hanjin/status.js';
import { statusMap as happyPost } from '../../carriers/happy-post/status.js';
import { statusMap as haypost } from '../../carriers/haypost/status.js';
import { statusMap as hctLogistics } from '../../carriers/hct-logistics/status.js';
import { statusMap as helthjem } from '../../carriers/helthjem/status.js';
import { statusMap as heppner } from '../../carriers/heppner/status.js';
import { statusMap as hepsijet } from '../../carriers/hepsijet/status.js';
import { statusMap as hermes } from '../../carriers/hermes/status.js';
import { statusMap as hermesAt } from '../../carriers/hermes-at/status.js';
import { statusMap as hermesDe } from '../../carriers/hermes-de/status.js';
import { statusMap as hitch } from '../../carriers/hitch/status.js';
import { statusMap as hispapost } from '../../carriers/hispapost/status.js';
import { statusMap as homeDeliveryTeam } from '../../carriers/home-delivery-team/status.js';
import { statusMap as homexpress } from '../../carriers/homexpress/status.js';
import { statusMap as hongkongPost } from '../../carriers/hongkong-post/status.js';
import { statusMap as hongtaiLogistics } from '../../carriers/hongtai-logistics/status.js';
import { statusMap as horcheGlobal } from '../../carriers/horche-global/status.js';
import { statusMap as horoz } from '../../carriers/horoz/status.js';
import { statusMap as houndExpress } from '../../carriers/hound-express/status.js';
import { statusMap as houngAhLoun } from '../../carriers/houng-ah-loun/status.js';
import { statusMap as hovership } from '../../carriers/hovership/status.js';
import { statusMap as hrParcel } from '../../carriers/hr-parcel/status.js';
import { statusMap as hrvatskaPosta } from '../../carriers/hrvatska-posta/status.js';
import { statusMap as hunterExpress } from '../../carriers/hunter-express/status.js';
import { statusMap as huahan } from '../../carriers/huahan/status.js';
import { statusMap as huayaExpress } from '../../carriers/huaya-express/status.js';
import { statusMap as huanyiInternational } from '../../carriers/huanyi-international/status.js';
import { statusMap as huaqiExpress } from '../../carriers/huaqi-express/status.js';
import { statusMap as markExpress } from '../../carriers/mark-express/status.js';
import { statusMap as feibaoLogistics } from '../../carriers/feibao-logistics/status.js';
import { statusMap as disuLogistics } from '../../carriers/disu-logistics/status.js';
import { statusMap as benniaoExpress } from '../../carriers/benniao-express/status.js';
import { statusMap as riyuLogistics } from '../../carriers/riyu-logistics/status.js';
import { statusMap as lindaoExpress } from '../../carriers/lindao-express/status.js';
import { statusMap as wanjiaLogistics } from '../../carriers/wanjia-logistics/status.js';
import { statusMap as huiyu } from '../../carriers/huiyu/status.js';
import { statusMap as hywl } from '../../carriers/hywl/status.js';
import { statusMap as iccWorldwide } from '../../carriers/icc-worldwide/status.js';
import { statusMap as icsCourier } from '../../carriers/ics-courier/status.js';
import { statusMap as idExpress } from '../../carriers/idexpress/status.js';
import { statusMap as idsLogistik } from '../../carriers/ids-logistik/status.js';
import { statusMap as ilyangLogis } from '../../carriers/ilyang-logis/status.js';
import { statusMap as imile } from '../../carriers/imile/status.js';
import { statusMap as indahLogistik } from '../../carriers/indah-logistik/status.js';
import { statusMap as indiaPost } from '../../carriers/india-post/status.js';
import { statusMap as inpost } from '../../carriers/inpost/status.js';
import { statusMap as instabox } from '../../carriers/instabox/status.js';
import { statusMap as budbee } from '../../carriers/budbee/status.js';
import { statusMap as instapack } from '../../carriers/instapack/status.js';
import { statusMap as integralPack } from '../../carriers/integral-pack/status.js';
import { statusMap as intelValley } from '../../carriers/intel-valley/status.js';
import { statusMap as intelcom } from '../../carriers/intelcom/status.js';
import { statusMap as internetExpress } from '../../carriers/internet-express/status.js';
import { statusMap as intereuropa } from '../../carriers/intereuropa/status.js';
import { statusMap as interrapidisimo } from '../../carriers/interrapidisimo/status.js';
import { statusMap as intexPaketdienst } from '../../carriers/intex-paketdienst/status.js';
import { statusMap as islandwideExpress } from '../../carriers/islandwide-express/status.js';
import { statusMap as israelPost } from '../../carriers/israel-post/status.js';
import { statusMap as istoreIsend } from '../../carriers/istore-isend/status.js';
import { statusMap as jAndT } from '../../carriers/j-and-t/status.js';
import { statusMap as jAndTAu } from '../../carriers/j-and-t-au/status.js';
import { statusMap as jAndTDe } from '../../carriers/j-and-t-de/status.js';
import { statusMap as jAndTCo } from '../../carriers/j-and-t-co/status.js';
import { statusMap as jAndTPe } from '../../carriers/j-and-t-pe/status.js';
import { statusMap as jAndTUk } from '../../carriers/j-and-t-uk/status.js';
import { statusMap as jntCargo } from '../../carriers/j-and-t-cargo/status.js';
import { statusMap as jntCargoPh } from '../../carriers/j-and-t-cargo-ph/status.js';
import { statusMap as jAndTEg } from '../../carriers/j-and-t-eg/status.js';
import { statusMap as jAndTMiddleEast } from '../../carriers/j-and-t-middle-east/status.js';
import { statusMap as jAndTMx } from '../../carriers/j-and-t-mx/status.js';
import { statusMap as jAndTCn } from '../../carriers/j-and-t-cn/status.js';
import { statusMap as janio } from '../../carriers/janio/status.js';
import { statusMap as japanPost } from '../../carriers/japan-post/status.js';
import { statusMap as jadlog } from '../../carriers/jadlog/status.js';
import { statusMap as jcex } from '../../carriers/jcex/status.js';
import { statusMap as jch } from '../../carriers/jch/status.js';
import { statusMap as jdLogistics } from '../../carriers/jd-logistics/status.js';
import { statusMap as jeebly } from '../../carriers/jeebly/status.js';
import { statusMap as jerseyPost } from '../../carriers/jersey-post/status.js';
import { statusMap as jetLogistic } from '../../carriers/jet-logistic/status.js';
import { statusMap as jetlineCouriers } from '../../carriers/jetline-couriers/status.js';
import { statusMap as jetizz } from '../../carriers/jetizz/status.js';
import { statusMap as jetspeed } from '../../carriers/jetspeed/status.js';
import { statusMap as jhgj } from '../../carriers/jhgj/status.js';
import { statusMap as jiayang } from '../../carriers/jiayang/status.js';
import { statusMap as jiayou } from '../../carriers/jiayou/status.js';
import { statusMap as jifan } from '../../carriers/jifan/status.js';
import { statusMap as jingguangLogistics } from '../../carriers/jingguang-logistics/status.js';
import { statusMap as jordanPost } from '../../carriers/jordan-post/status.js';
import { statusMap as jitsu } from '../../carriers/jitsu/status.js';
import { statusMap as jne } from '../../carriers/jne/status.js';
import { statusMap as joomLogistics } from '../../carriers/joom-logistics/status.js';
import { statusMap as jrsExpress } from '../../carriers/jrs-express/status.js';
import { statusMap as jrt } from '../../carriers/jrt/status.js';
import { statusMap as jsExpress } from '../../carriers/js-express/status.js';
import { statusMap as jumppoint } from '../../carriers/jumppoint/status.js';
import { statusMap as flashCourier } from '../../carriers/flash-courier/status.js';
import { statusMap as jumppointInternational } from '../../carriers/jumppoint-international/status.js';
import { statusMap as justShipSg } from '../../carriers/just-ship-sg/status.js';
import { statusMap as kangaServices } from '../../carriers/kanga-services/status.js';
import { statusMap as kazpost } from '../../carriers/kazpost/status.js';
import { statusMap as kecEcommerce } from '../../carriers/kec-ecommerce/status.js';
import { statusMap as kex } from '../../carriers/kex/status.js';
import { statusMap as kexExpressHk } from '../../carriers/kex-express-hk/status.js';
import { statusMap as kitTk } from '../../carriers/kit-tk/status.js';
import { statusMap as komonExpress } from '../../carriers/komon-express/status.js';
import { statusMap as koreaPost } from '../../carriers/korea-post/status.js';
import { statusMap as kolayGelsin } from '../../carriers/kolay-gelsin/status.js';
import { statusMap as kuayuanExpress } from '../../carriers/kuayuan-express/status.js';
import { statusMap as kuehneNagel } from '../../carriers/kuehne-nagel/status.js';
import { statusMap as kuwaitPost } from '../../carriers/kuwait-post/status.js';
import { statusMap as kunExpress } from '../../carriers/kun-express/status.js';
import { statusMap as kunyoung } from '../../carriers/kunyoung/status.js';
import { statusMap as kyoungdong } from '../../carriers/kyoungdong/status.js';
import { statusMap as kyrgyzPost } from '../../carriers/kyrgyz-post/status.js';
import { statusMap as lPost } from '../../carriers/l-post/status.js';
import { statusMap as laPoste } from '../../carriers/la-poste/status.js';
import { statusMap as laPosteBurkinaFaso } from '../../carriers/la-poste-burkina-faso/status.js';
import { statusMap as laPosteSenegal } from '../../carriers/la-poste-senegal/status.js';
import { statusMap as laarCourier } from '../../carriers/laar-courier/status.js';
import { statusMap as labaih } from '../../carriers/labaih/status.js';
import { statusMap as landmarkGlobal } from '../../carriers/landmark-global/status.js';
import { statusMap as lastOneMileCoop } from '../../carriers/last-one-mile-coop/status.js';
import { statusMap as latvijasPasts } from '../../carriers/latvijas-pasts/status.js';
import { statusMap as lbcExpress } from '../../carriers/lbc-express/status.js';
import { statusMap as ledaExpress } from '../../carriers/leda-express/status.js';
import { statusMap as leopardsCourier } from '../../carriers/leopards-courier/status.js';
import { statusMap as lexship } from '../../carriers/lexship/status.js';
import { statusMap as liccardi } from '../../carriers/liccardi/status.js';
import { statusMap as linearLogistics } from '../../carriers/linear-logistics/status.js';
import { statusMap as lietuvosPastas } from '../../carriers/lietuvos-pastas/status.js';
import { statusMap as lightningExpress } from '../../carriers/lightning-express/status.js';
import { statusMap as lineClear } from '../../carriers/line-clear/status.js';
import { statusMap as lingdong } from '../../carriers/lingdong/status.js';
import { statusMap as linhan } from '../../carriers/linhan/status.js';
import { statusMap as logixtrack } from '../../carriers/logixtrack/status.js';
import { statusMap as liuchen } from '../../carriers/liuchen/status.js';
import { statusMap as lianpaida } from '../../carriers/lianpaida/status.js';
import { statusMap as lionParcel } from '../../carriers/lion-parcel/status.js';
import { statusMap as logen } from '../../carriers/logen/status.js';
import { statusMap as loggi } from '../../carriers/loggi/status.js';
import { statusMap as logisimple } from '../../carriers/logisimple/status.js';
import { statusMap as logistiq } from '../../carriers/logistiq/status.js';
import { statusMap as logoix } from '../../carriers/logoix/status.js';
import { statusMap as loomisExpress } from '../../carriers/loomis-express/status.js';
import { statusMap as lotteGlobal } from '../../carriers/lotte-global/status.js';
import { statusMap as lxPantos } from '../../carriers/lx-pantos/status.js';
import { statusMap as mAndP } from '../../carriers/m-and-p/status.js';
import { statusMap as mOne } from '../../carriers/m-one/status.js';
import { statusMap as madhurCourier } from '../../carriers/madhur-courier/status.js';
import { statusMap as magyarPosta } from '../../carriers/magyar-posta/status.js';
import { statusMap as magicTrans } from '../../carriers/magic-trans/status.js';
import { statusMap as chronopostMa } from '../../carriers/chronopost-ma/status.js';
import { statusMap as mailamericas } from '../../carriers/mailamericas/status.js';
import { statusMap as mailplusAu } from '../../carriers/mailplus-au/status.js';
import { statusMap as mainfreight } from '../../carriers/mainfreight/status.js';
import { statusMap as makizto } from '../../carriers/makizto/status.js';
import { statusMap as makatiExpress } from '../../carriers/makati-express/status.js';
import { statusMap as maerskEcommerce } from '../../carriers/maersk-ecommerce/status.js';
import { statusMap as maltapost } from '../../carriers/maltapost/status.js';
import { statusMap as mandae } from '../../carriers/mandae/status.js';
import { statusMap as maritimeOntario } from '../../carriers/maritime-ontario/status.js';
import { statusMap as marutiAir } from '../../carriers/maruti-air/status.js';
import { statusMap as masspack } from '../../carriers/masspack/status.js';
import { statusMap as matkahuolto } from '../../carriers/matkahuolto/status.js';
import { statusMap as mauritiusPost } from '../../carriers/mauritius-post/status.js';
import { statusMap as maxPakket } from '../../carriers/max-pakket/status.js';
import { statusMap as mayiyinfu } from '../../carriers/mayiyinfu/status.js';
import { statusMap as mbeEs } from '../../carriers/mbe-es/status.js';
import { statusMap as mbeHr } from '../../carriers/mbe-hr/status.js';
import { statusMap as mbeIt } from '../../carriers/mbe-it/status.js';
import { statusMap as mdsCollivery } from '../../carriers/mds-collivery/status.js';
import { statusMap as polonez } from '../../carriers/polonez/status.js';
import { statusMap as pigeonship } from '../../carriers/pigeonship/status.js';
import { statusMap as piggyExpress } from '../../carriers/piggy-express/status.js';
import { statusMap as meest } from '../../carriers/meest/status.js';
import { statusMap as meihooPegasus } from '../../carriers/meihoo-pegasus/status.js';
import { statusMap as mesoGlobal } from '../../carriers/meso-global/status.js';
import { statusMap as mhi } from '../../carriers/mhi/status.js';
import { statusMap as messengerCz } from '../../carriers/messenger-cz/status.js';
import { statusMap as metropolitanWarehouse } from '../../carriers/metropolitan-warehouse/status.js';
import { statusMap as microExpress } from '../../carriers/micro-express/status.js';
import { statusMap as midlandTransport } from '../../carriers/midland-transport/status.js';
import { statusMap as mngKargo } from '../../carriers/mng-kargo/status.js';
import { statusMap as mondialRelay } from '../../carriers/mondial-relay/status.js';
import { statusMap as mongolInfinityPost } from '../../carriers/mongol-infinity-post/status.js';
import { statusMap as morningGlobal } from '../../carriers/morning-global/status.js';
import { statusMap as mrlGlobal } from '../../carriers/mrl-global/status.js';
import { statusMap as mrw } from '../../carriers/mrw/status.js';
import { statusMap as mtscn } from '../../carriers/mtscn/status.js';
import { statusMap as muser } from '../../carriers/muser/status.js';
import { statusMap as mylerz } from '../../carriers/mylerz/status.js';
import { statusMap as nacex } from '../../carriers/nacex/status.js';
import { statusMap as naqel } from '../../carriers/naqel/status.js';
import { statusMap as nationex } from '../../carriers/nationex/status.js';
import { statusMap as nextLevelDelivery } from '../../carriers/next-level-delivery/status.js';
import { statusMap as nhatTin } from '../../carriers/nhat-tin/status.js';
import { statusMap as nimExpress } from '../../carriers/nim-express/status.js';
import { statusMap as ninjaVan } from '../../carriers/ninja-van/status.js';
import { statusMap as nipost } from '../../carriers/nipost/status.js';
import { statusMap as nipponExpress } from '../../carriers/nippon-express/status.js';
import { statusMap as noLimit } from '../../carriers/no-limit/status.js';
import { statusMap as noest } from '../../carriers/noest/status.js';
import { statusMap as norskGlobal } from '../../carriers/norsk-global/status.js';
import { statusMap as northline } from '../../carriers/northline/status.js';
import { statusMap as novaGlobal } from '../../carriers/nova-global/status.js';
import { statusMap as novaPoshta } from '../../carriers/nova-poshta/status.js';
import { statusMap as nowCouriers } from '../../carriers/now-couriers/status.js';
import { statusMap as nox } from '../../carriers/nox/status.js';
import { statusMap as nzCouriers } from '../../carriers/nz-couriers/status.js';
import { statusMap as nzPost } from '../../carriers/nz-post/status.js';
import { statusMap as oakHarbor } from '../../carriers/oak-harbor/status.js';
import { statusMap as obibox } from '../../carriers/obibox/status.js';
import { statusMap as oca } from '../../carriers/oca/status.js';
import { statusMap as ocasa } from '../../carriers/ocasa/status.js';
import { statusMap as ocsAna } from '../../carriers/ocs-ana/status.js';
import { statusMap as ockCn } from '../../carriers/ock-cn/status.js';
import { statusMap as odmExpress } from '../../carriers/odm-express/status.js';
import { statusMap as oldDominion } from '../../carriers/old-dominion/status.js';
import { statusMap as olvaCourier } from '../../carriers/olva-courier/status.js';
import { statusMap as omgo } from '../../carriers/omgo/status.js';
import { statusMap as omniva } from '../../carriers/omniva/status.js';
import { statusMap as oneExpressAu } from '../../carriers/one-express-au/status.js';
import { statusMap as oneWorldExpress } from '../../carriers/one-world-express/status.js';
import { statusMap as onex } from '../../carriers/onex/status.js';
import { statusMap as ontrac } from '../../carriers/ontrac/status.js';
import { statusMap as optimaOvernight } from '../../carriers/optima-overnight/status.js';
import { statusMap as orlenPaczka } from '../../carriers/orlen-paczka/status.js';
import { statusMap as osmWorldwide } from '../../carriers/osm-worldwide/status.js';
import { statusMap as overseasExpress } from '../../carriers/overseas-express/status.js';
import { statusMap as ozonLogistics } from '../../carriers/ozon-logistics/status.js';
import { statusMap as ozonExpressMa } from '../../carriers/ozon-express-ma/status.js';
import { statusMap as paack } from '../../carriers/paack/status.js';
import { statusMap as packMan } from '../../carriers/pack-man/status.js';
import { statusMap as packeta } from '../../carriers/packeta/status.js';
import { statusMap as packlink } from '../../carriers/packlink/status.js';
import { statusMap as packs } from '../../carriers/packs/status.js';
import { statusMap as pactic } from '../../carriers/pactic/status.js';
import { statusMap as parcelOne } from '../../carriers/parcel-one/status.js';
import { statusMap as padtf } from '../../carriers/padtf/status.js';
import { statusMap as professionalCouriers } from '../../carriers/professional-couriers/status.js';
import { statusMap as paketCl } from '../../carriers/paket-cl/status.js';
import { statusMap as pakistanPost } from '../../carriers/pakistan-post/status.js';
import { statusMap as palletonline } from '../../carriers/palletonline/status.js';
import { statusMap as palletways } from '../../carriers/palletways/status.js';
import { statusMap as panduLogistics } from '../../carriers/pandu-logistics/status.js';
import { statusMap as paperfly } from '../../carriers/paperfly/status.js';
import { statusMap as paquetexpress } from '../../carriers/paquetexpress/status.js';
import { statusMap as parcelabc } from '../../carriers/parcelabc/status.js';
import { statusMap as parcelgrid } from '../../carriers/parcelgrid/status.js';
import { statusMap as parcelpoint } from '../../carriers/parcelpoint/status.js';
import { statusMap as pargo } from '../../carriers/pargo/status.js';
import { statusMap as passport } from '../../carriers/passport/status.js';
import { statusMap as pathaoCourier } from '../../carriers/pathao-courier/status.js';
import { statusMap as pbt } from '../../carriers/pbt/status.js';
import { statusMap as pcpExpress } from '../../carriers/pcp-express/status.js';
import { statusMap as pcsLogisticsVn } from '../../carriers/pcs-logistics-vn/status.js';
import { statusMap as pdnExpress } from '../../carriers/pdn-express/status.js';
import { statusMap as peddler } from '../../carriers/peddler/status.js';
import { statusMap as pdqChile } from '../../carriers/pdq-chile/status.js';
import { statusMap as pecom } from '../../carriers/pecom/status.js';
import { statusMap as pengyou } from '../../carriers/pengyou/status.js';
import { statusMap as peninsulaTruckLines } from '../../carriers/peninsula-truck-lines/status.js';
import { statusMap as pfcExpress } from '../../carriers/pfc-express/status.js';
import { statusMap as phlpost } from '../../carriers/phlpost/status.js';
import { statusMap as pflogistics } from '../../carriers/pflogistics/status.js';
import { statusMap as pilotFreight } from '../../carriers/pilot-freight/status.js';
import { statusMap as pinAg } from '../../carriers/pin-ag/status.js';
import { statusMap as pitneyBowes } from '../../carriers/pitney-bowes/status.js';
import { statusMap as pittOhio } from '../../carriers/pitt-ohio/status.js';
import { statusMap as planeteCourrier } from '../../carriers/planete-courrier/status.js';
import { statusMap as planzer } from '../../carriers/planzer/status.js';
import { statusMap as pocztaPolska } from '../../carriers/poczta-polska/status.js';
import { statusMap as posIndonesia } from '../../carriers/pos-indonesia/status.js';
import { statusMap as posMalaysia } from '../../carriers/pos-malaysia/status.js';
import { statusMap as postHaste } from '../../carriers/post-haste/status.js';
import { statusMap as postLuxembourg } from '../../carriers/post-luxembourg/status.js';
import { statusMap as postnetZa } from '../../carriers/postnet-za/status.js';
import { statusMap as postaFaroe } from '../../carriers/posta-faroe/status.js';
import { statusMap as postaKenya } from '../../carriers/posta-kenya/status.js';
import { statusMap as postaMoldovei } from '../../carriers/posta-moldovei/status.js';
import { statusMap as postaNorthMacedonia } from '../../carriers/posta-north-macedonia/status.js';
import { statusMap as postaRomana } from '../../carriers/posta-romana/status.js';
import { statusMap as postaShqiptare } from '../../carriers/posta-shqiptare/status.js';
import { statusMap as postaSlovenije } from '../../carriers/posta-slovenije/status.js';
import { statusMap as postaSrbije } from '../../carriers/posta-srbije/status.js';
import { statusMap as postaUganda } from '../../carriers/posta-uganda/status.js';
import { statusMap as posteItaliane } from '../../carriers/poste-italiane/status.js';
import { statusMap as postex } from '../../carriers/postex/status.js';
import { statusMap as postOne } from '../../carriers/post-one/status.js';
import { statusMap as postInternational } from '../../carriers/post-international/status.js';
import { statusMap as skladusa } from '../../carriers/skladusa/status.js';
import { statusMap as seinoSuperExpress } from '../../carriers/seino-super-express/status.js';
import { statusMap as xcargo } from '../../carriers/xcargo/status.js';
import { statusMap as posti } from '../../carriers/posti/status.js';
import { statusMap as postlogistics } from '../../carriers/postlogistics/status.js';
import { statusMap as postmediaParcelServices } from '../../carriers/postmedia-parcel-services/status.js';
import { statusMap as postnord } from '../../carriers/postnord/status.js';
import { statusMap as posturinn } from '../../carriers/posturinn/status.js';
import { statusMap as ppl } from '../../carriers/ppl/status.js';
import { statusMap as prd } from '../../carriers/prd/status.js';
import { statusMap as precisionDeliveries } from '../../carriers/precision-deliveries/status.js';
import { statusMap as premo } from '../../carriers/premo/status.js';
import { statusMap as proCarrier } from '../../carriers/pro-carrier/status.js';
import { statusMap as promptXpress } from '../../carriers/prompt-xpress/status.js';
import { statusMap as proships } from '../../carriers/proships/status.js';
import { statusMap as ptsWorldwideExpress } from '../../carriers/pts-worldwide-express/status.js';
import { statusMap as ptt } from '../../carriers/ptt/status.js';
import { statusMap as pullmanCargo } from '../../carriers/pullman-cargo/status.js';
import { statusMap as kdlepx } from '../../carriers/kdlepx/status.js';
import { statusMap as ekingExpress } from '../../carriers/eking-express/status.js';
import { statusMap as xpCourier } from '../../carriers/xp-courier/status.js';
import { statusMap as iccCourierGr } from '../../carriers/icc-courier-gr/status.js';
import { statusMap as asapCouriers } from '../../carriers/asap-couriers/status.js';
import { statusMap as purolator } from '../../carriers/purolator/status.js';
import { statusMap as purolatorFreight } from '../../carriers/purolator-freight/status.js';
import { statusMap as pwb } from '../../carriers/pwb/status.js';
import { statusMap as quantiumSolutions } from '../../carriers/quantium-solutions/status.js';
import { statusMap as quickRabbit } from '../../carriers/quick-rabbit/status.js';
import { statusMap as quicksilverSa } from '../../carriers/quicksilver-sa/status.js';
import { statusMap as quiqup } from '../../carriers/quiqup/status.js';
import { statusMap as qwintry } from '../../carriers/qwintry/status.js';
import { statusMap as raben } from '../../carriers/raben/status.js';
import { statusMap as ramHandToHand } from '../../carriers/ram-hand-to-hand/status.js';
import { statusMap as recibelo } from '../../carriers/recibelo/status.js';
import { statusMap as redpack } from '../../carriers/redpack/status.js';
import { statusMap as redur } from '../../carriers/redur/status.js';
import { statusMap as rexIndonesia } from '../../carriers/rex-indonesia/status.js';
import { statusMap as redx } from '../../carriers/redx/status.js';
import { statusMap as relaisColis } from '../../carriers/relais-colis/status.js';
import { statusMap as relaytech } from '../../carriers/relaytech/status.js';
import { statusMap as rincos } from '../../carriers/rincos/status.js';
import { statusMap as rivigo } from '../../carriers/rivigo/status.js';
import { statusMap as rlCarriers } from '../../carriers/rl-carriers/status.js';
import { statusMap as roadrunner } from '../../carriers/roadrunner/status.js';
import { statusMap as rohligSuus } from '../../carriers/rohlig-suus/status.js';
import { statusMap as rossExpress } from '../../carriers/ross-express/status.js';
import { statusMap as rodonaves } from '../../carriers/rodonaves/status.js';
import { statusMap as rozetkaDelivery } from '../../carriers/rozetka-delivery/status.js';
import { statusMap as royalExpressMm } from '../../carriers/royal-express-mm/status.js';
import { statusMap as royalMail } from '../../carriers/royal-mail/status.js';
import { statusMap as rpxIndonesia } from '../../carriers/rpx-indonesia/status.js';
import { statusMap as runnerExpress } from '../../carriers/runner-express/status.js';
import { statusMap as rxo } from '../../carriers/rxo/status.js';
import { statusMap as saia } from '../../carriers/saia/status.js';
import { statusMap as sagawa } from '../../carriers/sagawa/status.js';
import { statusMap as safeMoveExpress } from '../../carriers/safe-move-express/status.js';
import { statusMap as safexpress } from '../../carriers/safexpress/status.js';
import { statusMap as sagawaGlobal } from '../../carriers/sagawa-global/status.js';
import { statusMap as safewayExpressCargo } from '../../carriers/safeway-express-cargo/status.js';
import { statusMap as sailpost } from '../../carriers/sailpost/status.js';
import { statusMap as sameday } from '../../carriers/sameday/status.js';
import { statusMap as sapxExpress } from '../../carriers/sapx-express/status.js';
import { statusMap as satUkraine } from '../../carriers/sat-ukraine/status.js';
import { statusMap as saudiPost } from '../../carriers/saudi-post/status.js';
import { statusMap as seino } from '../../carriers/seino/status.js';
import { statusMap as seko } from '../../carriers/seko/status.js';
import { statusMap as sendex } from '../../carriers/sendex/status.js';
import { statusMap as sendle } from '../../carriers/sendle/status.js';
import { statusMap as shippit } from '../../carriers/shippit/status.js';
import { statusMap as sending } from '../../carriers/sending/status.js';
import { statusMap as serpost } from '../../carriers/serpost/status.js';
import { statusMap as servientrega } from '../../carriers/servientrega/status.js';
import { statusMap as seur } from '../../carriers/seur/status.js';
import { statusMap as sfExpress } from '../../carriers/sf-express/status.js';
import { statusMap as sfc } from '../../carriers/sfc/status.js';
import { statusMap as jomalls } from '../../carriers/jomalls/status.js';
import { statusMap as shadowfax } from '../../carriers/shadowfax/status.js';
import { statusMap as shaqExpress } from '../../carriers/shaq-express/status.js';
import { statusMap as shengao } from '../../carriers/shengao/status.js';
import { statusMap as shengfengLogistics } from '../../carriers/shengfeng-logistics/status.js';
import { statusMap as jinyuxiang } from '../../carriers/jinyuxiang/status.js';
import { statusMap as shenshijie } from '../../carriers/shenshijie/status.js';
import { statusMap as shipa } from '../../carriers/shipa/status.js';
import { statusMap as shipblu } from '../../carriers/shipblu/status.js';
import { statusMap as shipbob } from '../../carriers/shipbob/status.js';
import { statusMap as shipentegra } from '../../carriers/shipentegra/status.js';
import { statusMap as shiprocket } from '../../carriers/shiprocket/status.js';
import { statusMap as shipglobalIn } from '../../carriers/shipglobal-in/status.js';
import { statusMap as shipagentIn } from '../../carriers/shipagent-in/status.js';
import { statusMap as shipter } from '../../carriers/shipter/status.js';
import { statusMap as shouwu } from '../../carriers/shouwu/status.js';
import { statusMap as shreeAnjani } from '../../carriers/shree-anjani/status.js';
import { statusMap as shreeMaruti } from '../../carriers/shree-maruti/status.js';
import { statusMap as singaporePost } from '../../carriers/singapore-post/status.js';
import { statusMap as skroutzLastMile } from '../../carriers/skroutz-last-mile/status.js';
import { statusMap as skybox } from '../../carriers/skybox/status.js';
import { statusMap as skyking } from '../../carriers/skyking/status.js';
import { statusMap as skynetIn } from '../../carriers/skynet-in/status.js';
import { statusMap as skynetSa } from '../../carriers/skynet-sa/status.js';
import { statusMap as skynetWorldwide } from '../../carriers/skynet-worldwide/status.js';
import { statusMap as skypostal } from '../../carriers/skypostal/status.js';
import { statusMap as skyquick } from '../../carriers/skyquick/status.js';
import { statusMap as skyworldAirCargo } from '../../carriers/skyworld-air-cargo/status.js';
import { statusMap as slgtrax } from '../../carriers/slgtrax/status.js';
import { statusMap as slovakParcelService } from '../../carriers/slovak-parcel-service/status.js';
import { statusMap as slovenskaPosta } from '../../carriers/slovenska-posta/status.js';
import { statusMap as smsaExpress } from '../../carriers/smsa-express/status.js';
import { statusMap as smurfsExpress } from '../../carriers/smurfs-express/status.js';
import { statusMap as somaliPost } from '../../carriers/somali-post/status.js';
import { statusMap as southAfricanPost } from '../../carriers/south-african-post-office/status.js';
import { statusMap as southeasternFreightLines } from '../../carriers/southeastern-freight-lines/status.js';
import { statusMap as southwesternMotorTransport } from '../../carriers/southwestern-motor-transport/status.js';
import { statusMap as spExpress } from '../../carriers/sp-express/status.js';
import { statusMap as spaceship } from '../../carriers/spaceship/status.js';
import { statusMap as sparkKz } from '../../carriers/spark-kz/status.js';
import { statusMap as spedireComodo } from '../../carriers/spedirecomodo/status.js';
import { statusMap as speeDee } from '../../carriers/spee-dee/status.js';
import { statusMap as speedAndSafe } from '../../carriers/speed-and-safe/status.js';
import { statusMap as speedaf } from '../../carriers/speedaf/status.js';
import { statusMap as speedex } from '../../carriers/speedex/status.js';
import { statusMap as speedpak } from '../../carriers/speedpak/status.js';
import { statusMap as speedx } from '../../carriers/speedx/status.js';
import { statusMap as speedy } from '../../carriers/speedy/status.js';
import { statusMap as springGds } from '../../carriers/spring-gds/status.js';
import { statusMap as sptexp } from '../../carriers/sptexp/status.js';
import { statusMap as spxBr } from '../../carriers/spx-br/status.js';
import { statusMap as spxId } from '../../carriers/spx-id/status.js';
import { statusMap as spxMy } from '../../carriers/spx-my/status.js';
import { statusMap as spxPh } from '../../carriers/spx-ph/status.js';
import { statusMap as spxSg } from '../../carriers/spx-sg/status.js';
import { statusMap as spxTh } from '../../carriers/spx-th/status.js';
import { statusMap as spxTw } from '../../carriers/spx-tw/status.js';
import { statusMap as spxVn } from '../../carriers/spx-vn/status.js';
import { statusMap as stCourier } from '../../carriers/st-courier/status.js';
import { statusMap as stallionExpress } from '../../carriers/stallion-express/status.js';
import { statusMap as starexAz } from '../../carriers/starex-az/status.js';
import { statusMap as starken } from '../../carriers/starken/status.js';
import { statusMap as starlinksGlobal } from '../../carriers/starlinks-global/status.js';
import { statusMap as sto } from '../../carriers/sto/status.js';
import { statusMap as stone3pl } from '../../carriers/stone3pl/status.js';
import { statusMap as straightship } from '../../carriers/straightship/status.js';
import { statusMap as sundarbanCourier } from '../../carriers/sundarban-courier/status.js';
import { statusMap as suhu } from '../../carriers/suhu/status.js';
import { statusMap as sunyou } from '../../carriers/sunyou/status.js';
import { statusMap as superbExpress } from '../../carriers/superb-express/status.js';
import { statusMap as superParcelTrack } from '../../carriers/super-parcel-track/status.js';
import { statusMap as sutengExpress } from '../../carriers/suteng-express/status.js';
import { statusMap as swiftx } from '../../carriers/swiftx/status.js';
import { statusMap as swissPost } from '../../carriers/swiss-post/status.js';
import { statusMap as swissPostCargo } from '../../carriers/swiss-post-cargo/status.js';
import { statusMap as sxwExpress } from '../../carriers/sxw-express/status.js';
import { statusMap as szendex } from '../../carriers/szendex/status.js';
import { statusMap as tCat } from '../../carriers/t-cat/status.js';
import { statusMap as tGroup } from '../../carriers/t-group/status.js';
import { statusMap as takesend } from '../../carriers/takesend/status.js';
import { statusMap as tanzaniaPosts } from '../../carriers/tanzania-posts/status.js';
import { statusMap as tasCourier } from '../../carriers/tas-courier/status.js';
import { statusMap as promedDelivery } from '../../carriers/promed-delivery/status.js';
import { statusMap as taxydema } from '../../carriers/taxydema/status.js';
import { statusMap as tccCo } from '../../carriers/tcc-co/status.js';
import { statusMap as taqbinHk } from '../../carriers/taqbin-hk/status.js';
import { statusMap as tciExpress } from '../../carriers/tci-express/status.js';
import { statusMap as tcsPakistan } from '../../carriers/tcs-pakistan/status.js';
import { statusMap as tdn } from '../../carriers/tdn/status.js';
import { statusMap as tealca } from '../../carriers/tealca/status.js';
import { statusMap as teamExpressAe } from '../../carriers/team-express-ae/status.js';
import { statusMap as teamGlobalExpress } from '../../carriers/team-global-express/status.js';
import { statusMap as teamWorldwide } from '../../carriers/team-worldwide/status.js';
import { statusMap as techlink } from '../../carriers/techlink/status.js';
import { statusMap as teleship } from '../../carriers/teleship/status.js';
import { statusMap as tfmExpress } from '../../carriers/tfm-express/status.js';
import { statusMap as tforceFreight } from '../../carriers/tforce-freight/status.js';
import { statusMap as tforceLogistics } from '../../carriers/tforce-logistics/status.js';
import { statusMap as thailandPost } from '../../carriers/thailand-post/status.js';
import { statusMap as theCourierGuy } from '../../carriers/the-courier-guy/status.js';
import { statusMap as thhy } from '../../carriers/thhy/status.js';
import { statusMap as tiki } from '../../carriers/tiki/status.js';
import { statusMap as tinikaa } from '../../carriers/tinikaa/status.js';
import { statusMap as tiui } from '../../carriers/tiui/status.js';
import { statusMap as tipsa } from '../../carriers/tipsa/status.js';
import { statusMap as tiptop } from '../../carriers/tiptop/status.js';
import { statusMap as tirupatiCourier } from '../../carriers/tirupati-courier/status.js';
import { statusMap as tmmExpress } from '../../carriers/tmm-express/status.js';
import { statusMap as tmwExpress } from '../../carriers/tmw-express/status.js';
import { statusMap as iflow } from '../../carriers/iflow/status.js';
import { statusMap as tnt } from '../../carriers/tnt/status.js';
import { statusMap as tntAu } from '../../carriers/tnt-au/status.js';
import { statusMap as tntIt } from '../../carriers/tnt-it/status.js';
import { statusMap as todayKr } from '../../carriers/today-kr/status.js';
import { statusMap as tonami } from '../../carriers/tonami/status.js';
import { statusMap as topLogisticsAu } from '../../carriers/top-logistics-au/status.js';
import { statusMap as toptrans } from '../../carriers/toptrans/status.js';
import { statusMap as tpLogisticsTh } from '../../carriers/tp-logistics-th/status.js';
import { statusMap as topyou } from '../../carriers/topyou/status.js';
import { statusMap as torrestir } from '../../carriers/torrestir/status.js';
import { statusMap as totalExpress } from '../../carriers/total-express/status.js';
import { statusMap as totalTransportation } from '../../carriers/total-transportation/status.js';
import { statusMap as toyou } from '../../carriers/toyou/status.js';
import { statusMap as trackingsGe } from '../../carriers/trackings-ge/status.js';
import { statusMap as trackon } from '../../carriers/trackon/status.js';
import { statusMap as tracxLogis } from '../../carriers/tracx-logis/status.js';
import { statusMap as unLine } from '../../carriers/un-line/status.js';
import { statusMap as postaplus } from '../../carriers/postaplus/status.js';
import { statusMap as mapleLogistics } from '../../carriers/maple-logistics/status.js';
import { statusMap as tritonExpress } from '../../carriers/triton-express/status.js';
import { statusMap as daiichi } from '../../carriers/daiichi/status.js';
import { statusMap as heyCouriers } from '../../carriers/hey-couriers/status.js';
import { statusMap as ncsCourier } from '../../carriers/ncs-courier/status.js';
import { statusMap as jlog } from '../../carriers/jlog/status.js';
import { statusMap as sbsSokuhai } from '../../carriers/sbs-sokuhai/status.js';
import { statusMap as pickupp } from '../../carriers/pickupp/status.js';
import { statusMap as pickuppSg } from '../../carriers/pickupp-sg/status.js';
import { statusMap as qtrack } from '../../carriers/qtrack/status.js';
import { statusMap as transOFlex } from '../../carriers/trans-o-flex/status.js';
import { statusMap as transaher } from '../../carriers/transaher/status.js';
import { statusMap as transnatur } from '../../carriers/transnatur/status.js';
import { statusMap as transcorp } from '../../carriers/transcorp/status.js';
import { statusMap as trendyolExpress } from '../../carriers/trendyol-express/status.js';
import { statusMap as trunkrs } from '../../carriers/trunkrs/status.js';
import { statusMap as trusk } from '../../carriers/trusk/status.js';
import { statusMap as transmission } from '../../carriers/transmission/status.js';
import { statusMap as tsjy } from '../../carriers/tsjy/status.js';
import { statusMap as tstCfExpress } from '../../carriers/tst-cf-express/status.js';
import { statusMap as ttkEurope } from '../../carriers/ttk-europe/status.js';
import { statusMap as tufesa } from '../../carriers/tufesa/status.js';
import { statusMap as twsExpress } from '../../carriers/tws-express/status.js';
import { statusMap as ubiSmartParcel } from '../../carriers/ubi-smart-parcel/status.js';
import { statusMap as ukpWorldwide } from '../../carriers/ukp-worldwide/status.js';
import { statusMap as ukrposhta } from '../../carriers/ukrposhta/status.js';
import { statusMap as unieuro } from '../../carriers/unieuro/status.js';
import { statusMap as unitedDeliveryService } from '../../carriers/united-delivery-service/status.js';
import { statusMap as uniuni } from '../../carriers/uniuni/status.js';
import { statusMap as unipostExpress } from '../../carriers/unipost-express/status.js';
import { statusMap as upaya } from '../../carriers/upaya/status.js';
import { statusMap as ups } from '../../carriers/ups/status.js';
import { statusMap as uralExpress } from '../../carriers/ural-express/status.js';
import { statusMap as urbano } from '../../carriers/urbano/status.js';
import { statusMap as urbanoAr } from '../../carriers/urbano-ar/status.js';
import { statusMap as urvaam } from '../../carriers/urvaam/status.js';
import { statusMap as usps } from '../../carriers/usps/status.js';
import { statusMap as uzbekistanPost } from '../../carriers/uzbekistan-post/status.js';
import { statusMap as valmo } from '../../carriers/valmo/status.js';
import { statusMap as vaspExpresso } from '../../carriers/vasp-expresso/status.js';
import { statusMap as vdtrack } from '../../carriers/vdtrack/status.js';
import { statusMap as veho } from '../../carriers/veho/status.js';
import { statusMap as veloces } from '../../carriers/veloces/status.js';
import { statusMap as venipak } from '../../carriers/venipak/status.js';
import { statusMap as viaCargo } from '../../carriers/via-cargo/status.js';
import { statusMap as viadireta } from '../../carriers/viadireta/status.js';
import { statusMap as viapost } from '../../carriers/viapost/status.js';
import { statusMap as vietAnExpress } from '../../carriers/viet-an-express/status.js';
import { statusMap as viettelPost } from '../../carriers/viettel-post/status.js';
import { statusMap as vnlin } from '../../carriers/vnlin/status.js';
import { statusMap as vnpost } from '../../carriers/vnpost/status.js';
import { statusMap as vimenpaq } from '../../carriers/vimenpaq/status.js';
import { statusMap as vintedGo } from '../../carriers/vinted-go/status.js';
import { statusMap as vipex } from '../../carriers/vipex/status.js';
import { statusMap as vitranExpress } from '../../carriers/vitran-express/status.js';
import { statusMap as vozovoz } from '../../carriers/vozovoz/status.js';
import { statusMap as vrlLogistics } from '../../carriers/vrl-logistics/status.js';
import { statusMap as vtFreightExpress } from '../../carriers/vt-freight-express/status.js';
import { statusMap as wanbexpress } from '../../carriers/wanbexpress/status.js';
import { statusMap as wahana } from '../../carriers/wahana/status.js';
import { statusMap as walmart } from '../../carriers/walmart/status.js';
import { statusMap as wedo } from '../../carriers/wedo/status.js';
import { statusMap as weWorldExpress } from '../../carriers/we-world-express/status.js';
import { statusMap as westernPost } from '../../carriers/western-post/status.js';
import { statusMap as whistl } from '../../carriers/whistl/status.js';
import { statusMap as whizDelivery } from '../../carriers/whiz-delivery/status.js';
import { statusMap as wiio } from '../../carriers/wiio/status.js';
import { statusMap as winit } from '../../carriers/winit/status.js';
import { statusMap as wldExpress } from '../../carriers/wld-express/status.js';
import { statusMap as wooliiporter } from '../../carriers/wooliiporter/status.js';
import { statusMap as xdeLogistics } from '../../carriers/xde-logistics/status.js';
import { statusMap as xdp } from '../../carriers/xdp/status.js';
import { statusMap as xgs } from '../../carriers/xgs/status.js';
import { statusMap as xingheFreight } from '../../carriers/xinghe-freight/status.js';
import { statusMap as xingyunyi } from '../../carriers/xingyunyi/status.js';
import { statusMap as xlcourier } from '../../carriers/xlcourier/status.js';
import { statusMap as xpoLtl } from '../../carriers/xpo-ltl/status.js';
import { statusMap as xpressCourierLink } from '../../carriers/xpress-courier-link/status.js';
import { statusMap as xpressbees } from '../../carriers/xpressbees/status.js';
import { statusMap as yalidine } from '../../carriers/yalidine/status.js';
import { statusMap as yamato } from '../../carriers/yamato/status.js';
import { statusMap as xylShips } from '../../carriers/xyl-ships/status.js';
import { statusMap as yanwen } from '../../carriers/yanwen/status.js';
import { statusMap as yaoqiLogistics } from '../../carriers/yaoqi-logistics/status.js';
import { statusMap as yunda } from '../../carriers/yunda/status.js';
import { statusMap as ywe } from '../../carriers/ywe/status.js';
import { statusMap as ywbz } from '../../carriers/ywbz/status.js';
import { statusMap as ycsLogistics } from '../../carriers/ycs-logistics/status.js';
import { statusMap as ydh } from '../../carriers/ydh/status.js';
import { statusMap as zto } from '../../carriers/zto/status.js';
import { statusMap as ztoFreight } from '../../carriers/zto-freight/status.js';
import { statusMap as ztoInternational } from '../../carriers/zto-international/status.js';
import { statusMap as yto } from '../../carriers/yto/status.js';
import { statusMap as youbangExpress } from '../../carriers/youbang-express/status.js';
import { statusMap as yunexpress } from '../../carriers/yunexpress/status.js';
import { statusMap as yusuda } from '../../carriers/yusuda/status.js';
import { statusMap as yuxinLogistics } from '../../carriers/yuxin-logistics/status.js';
import { statusMap as hainanAirlinesCargo } from '../../carriers/hainan-airlines-cargo/status.js';
import { statusMap as yilongLogistics } from '../../carriers/yilong-logistics/status.js';
import { statusMap as ywycgj } from '../../carriers/ywycgj/status.js';
import { statusMap as yibaiSupplyChain } from '../../carriers/yibai-supply-chain/status.js';
import { statusMap as zjhcexp } from '../../carriers/zjhcexp/status.js';
import { statusMap as yurticiKargo } from '../../carriers/yurtici-kargo/status.js';
import { statusMap as yypost } from '../../carriers/yypost/status.js';
import { statusMap as zajel } from '../../carriers/zajel/status.js';
import { statusMap as zajil } from '../../carriers/zajil/status.js';
import { statusMap as zeleris } from '../../carriers/zeleris/status.js';
import { statusMap as zecheng } from '../../carriers/zecheng/status.js';
import { statusMap as dingxinYuntong } from '../../carriers/dingxin-yuntong/status.js';
import { statusMap as junhe } from '../../carriers/junhe/status.js';
import { statusMap as zhongzhouLogistics } from '../../carriers/zhongzhou-logistics/status.js';
import { statusMap as zoomVe } from '../../carriers/zoom-ve/status.js';
import { statusMap as zrExpress } from '../../carriers/zr-express/status.js';
import { statusMap as fezDelivery } from '../../carriers/fez-delivery/status.js';
import { statusMap as junfengInternational } from '../../carriers/junfeng-international/status.js';
import { statusMap as shipglobalUs } from '../../carriers/shipglobal-us/status.js';
import { statusMap as royaleInternational } from '../../carriers/royale-international/status.js';
import { statusMap as topdelivery } from '../../carriers/topdelivery/status.js';
import { statusMap as jAndTBr } from '../../carriers/j-and-t-br/status.js';
import { statusMap as jAndTMy } from '../../carriers/j-and-t-my/status.js';
import { statusMap as zheldor } from '../../carriers/zheldor/status.js';
import { statusMap as costcoLogistics } from '../../carriers/costco-logistics/status.js';
import { statusMap as kargoturk } from '../../carriers/kargoturk/status.js';
import { statusMap as karibuParcels } from '../../carriers/karibu-parcels/status.js';
import { statusMap as tumaboda } from '../../carriers/tumaboda/status.js';
import { statusMap as profitFields } from '../../carriers/profit-fields/status.js';
import { statusMap as ftdNz } from '../../carriers/ftd-nz/status.js';
import { statusMap as bestFreightCn } from '../../carriers/best-freight-cn/status.js';
import { statusMap as lhtex } from '../../carriers/lhtex/status.js';
import { statusMap as lmParcel } from '../../carriers/lm-parcel/status.js';
import { statusMap as znlogic } from '../../carriers/znlogic/status.js';
import { statusMap as vXpress } from '../../carriers/v-xpress/status.js';
import { statusMap as airspeed } from '../../carriers/airspeed/status.js';
import { statusMap as freightwaysGlobal } from '../../carriers/freightways-global/status.js';
import { statusMap as fxdcPost } from '../../carriers/fxdc-post/status.js';
import { statusMap as frontierCa } from '../../carriers/frontier-ca/status.js';
import { statusMap as expedico } from '../../carriers/expedico/status.js';
import { statusMap as pdu } from '../../carriers/pdu/status.js';
import { statusMap as actLogistics } from '../../carriers/act-logistics/status.js';
import { statusMap as airwaysCourierIn } from '../../carriers/airways-courier-in/status.js';
import { statusMap as akisExpress } from '../../carriers/akis-express/status.js';
import { statusMap as ambroExpress } from '../../carriers/ambro-express/status.js';
import { statusMap as apgEcommerce } from '../../carriers/apg-ecommerce/status.js';
import { statusMap as bigfootExpress } from '../../carriers/bigfoot-express/status.js';
import { statusMap as bizCourier } from '../../carriers/biz-courier/status.js';
import { statusMap as cvc } from '../../carriers/cvc/status.js';
import { statusMap as diakinisis } from '../../carriers/diakinisis/status.js';
import { statusMap as fasterShipe } from '../../carriers/faster-shipe/status.js';
import { statusMap as firstFlightMe } from '../../carriers/first-flight-me/status.js';
import { statusMap as gbsBroker } from '../../carriers/gbs-broker/status.js';
import { statusMap as heronaExpress } from '../../carriers/herona-express/status.js';
import { statusMap as hopEnvios } from '../../carriers/hop-envios/status.js';
import { statusMap as interlogistica } from '../../carriers/interlogistica/status.js';
import { statusMap as intertownTransport } from '../../carriers/intertown-transport/status.js';
import { statusMap as primetimeExpress } from '../../carriers/primetime-express/status.js';
import { statusMap as jkjExpress } from '../../carriers/jkj-express/status.js';
import { statusMap as optionCouriers } from '../../carriers/option-couriers/status.js';
import { statusMap as intrasJp } from '../../carriers/intras-jp/status.js';
import { statusMap as jasWorldwide } from '../../carriers/jas-worldwide/status.js';
import { statusMap as kingKongExpress } from '../../carriers/king-kong-express/status.js';
import { statusMap as lafasta } from '../../carriers/lafasta/status.js';
import { statusMap as m24Logistics } from '../../carriers/m24-logistics/status.js';
import { statusMap as moranTransportation } from '../../carriers/moran-transportation/status.js';
import { statusMap as paxel } from '../../carriers/paxel/status.js';
import { statusMap as pxcPacific } from '../../carriers/pxc-pacific/status.js';
import { statusMap as rayspeed } from '../../carriers/rayspeed/status.js';
import { statusMap as relayExpress } from '../../carriers/relay-express/status.js';
import { statusMap as jpHome } from '../../carriers/jp-home/status.js';
import { statusMap as rhenusDe } from '../../carriers/rhenus-de/status.js';
import { statusMap as rhenusIt } from '../../carriers/rhenus-it/status.js';
import { statusMap as shipgce } from '../../carriers/shipgce/status.js';
import { statusMap as sway } from '../../carriers/sway/status.js';
import { statusMap as tamex } from '../../carriers/tamex/status.js';
import { statusMap as tigFreight } from '../../carriers/tig-freight/status.js';
import { statusMap as useaExpress } from '../../carriers/usea-express/status.js';
import { statusMap as velocityExpressIn } from '../../carriers/velocity-express-in/status.js';
import { statusMap as wangjing3cq } from '../../carriers/wangjing-3cq/status.js';
import { statusMap as xExpressRs } from '../../carriers/x-express-rs/status.js';
import { statusMap as xindus } from '../../carriers/xindus/status.js';
import { statusMap as uofExpress } from '../../carriers/uof-express/status.js';
import { statusMap as deliveryAuto } from '../../carriers/delivery-auto/status.js';
import { statusMap as fastwayZa } from '../../carriers/fastway-za/status.js';
import { statusMap as glsCa } from '../../carriers/gls-ca/status.js';
import { statusMap as gollog } from '../../carriers/gollog/status.js';
import { statusMap as lexTh } from '../../carriers/lex-th/status.js';
import { statusMap as sentralCargo } from '../../carriers/sentral-cargo/status.js';
import { statusMap as birGundeKargo } from '../../carriers/bir-gunde-kargo/status.js';
import { statusMap as golilla } from '../../carriers/golilla/status.js';
import { statusMap as yolKargo } from '../../carriers/yol-kargo/status.js';
import { statusMap as matson } from '../../carriers/matson/status.js';
import { statusMap as skifCargo } from '../../carriers/skif-cargo/status.js';
import { statusMap as hiTrans } from '../../carriers/hi-trans/status.js';
import { statusMap as oceanNetworkExpress } from '../../carriers/ocean-network-express/status.js';
import { statusMap as coscoShippingLines } from '../../carriers/cosco-shipping-lines/status.js';
import { statusMap as oocl } from '../../carriers/oocl/status.js';
import { statusMap as maersk } from '../../carriers/maersk/status.js';
import { statusMap as msc } from '../../carriers/msc/status.js';
import { statusMap as hmm } from '../../carriers/hmm/status.js';
import { statusMap as zim } from '../../carriers/zim/status.js';
import { statusMap as yangMing } from '../../carriers/yang-ming/status.js';
import { statusMap as wanHai } from '../../carriers/wan-hai/status.js';
import { statusMap as cuLines } from '../../carriers/cu-lines/status.js';
import { statusMap as kmtc } from '../../carriers/kmtc/status.js';
import { statusMap as swireShipping } from '../../carriers/swire-shipping/status.js';
import { statusMap as airInuit } from '../../carriers/air-inuit/status.js';
import { statusMap as acplCargo } from '../../carriers/acpl-cargo/status.js';
import { statusMap as jtlExpressId } from '../../carriers/jtl-express-id/status.js';
import { statusMap as twentyOneExpress } from '../../carriers/21-express-id/status.js';
import { statusMap as spedire } from '../../carriers/spedire/status.js';
import { statusMap as danx } from '../../carriers/danx/status.js';
import { statusMap as bicLogiService } from '../../carriers/bic-logi-service/status.js';
import { statusMap as unitrade } from '../../carriers/unitrade/status.js';
import { statusMap as s7Cargo } from '../../carriers/s7-cargo/status.js';
import { statusMap as uralAirlinesCargo } from '../../carriers/ural-airlines-cargo/status.js';
import { statusMap as silkWayWest } from '../../carriers/silk-way-west/status.js';
import { statusMap as postaBezHranic } from '../../carriers/posta-bez-hranic/status.js';
import { statusMap as airmee } from '../../carriers/airmee/status.js';
import { statusMap as e24metroCa } from '../../carriers/e24metro-ca/status.js';
import { statusMap as highEnergyTransport } from '../../carriers/high-energy-transport/status.js';
import { statusMap as ryderLastMile } from '../../carriers/ryder-last-mile/status.js';
import { statusMap as kargolife } from '../../carriers/kargolife/status.js';
import { statusMap as topparcel } from '../../carriers/topparcel/status.js';
import { statusMap as usendChile } from '../../carriers/usend-chile/status.js';
import { statusMap as phantomCouriers } from '../../carriers/phantom-couriers/status.js';
import { statusMap as gaintLogistic } from '../../carriers/gaint-logistic/status.js';
import { statusMap as milaha } from '../../carriers/milaha/status.js';
import { statusMap as sarjakContainerLines } from '../../carriers/sarjak-container-lines/status.js';
import { statusMap as ckLine } from '../../carriers/ck-line/status.js';
import { statusMap as vascoMaritime } from '../../carriers/vasco-maritime/status.js';
import { statusMap as romocean } from '../../carriers/romocean/status.js';
import { statusMap as amass } from '../../carriers/amass/status.js';
import { statusMap as apmLogistics } from '../../carriers/apm-logistics/status.js';
import { statusMap as depo } from '../../carriers/depo/status.js';
import { statusMap as gintracom } from '../../carriers/gintracom/status.js';
import { statusMap as transglobalExpress } from '../../carriers/transglobal-express/status.js';
import { statusMap as turkonLine } from '../../carriers/turkon-line/status.js';
import { statusMap as hapagLloyd } from '../../carriers/hapag-lloyd/status.js';
import { statusMap as bimanBangladesh } from '../../carriers/biman-bangladesh/status.js';
import { statusMap as cargolux } from '../../carriers/cargolux/status.js';
import { statusMap as cargologic } from '../../carriers/cargologic/status.js';
import { statusMap as copaAirlinesCargo } from '../../carriers/copa-airlines-cargo/status.js';
import { statusMap as airasiaCargo } from '../../carriers/airasia-cargo/status.js';
import { statusMap as daytonaExpress } from '../../carriers/daytona-express/status.js';
import { statusMap as dragonflyNl } from '../../carriers/dragonfly-nl/status.js';
import { statusMap as emoTrans } from '../../carriers/emo-trans/status.js';
import { statusMap as numarkTransportation } from '../../carriers/numark-transportation/status.js';
import { statusMap as jtsExpress } from '../../carriers/jts-express/status.js';
import { statusMap as hyperionTms } from '../../carriers/mountain-movers/status.js';
import { statusMap as polarExpress } from '../../carriers/polar-express/status.js';
import { statusMap as goodExpressUs } from '../../carriers/good-express-us/status.js';
import { statusMap as swissUniversalExpress } from '../../carriers/swiss-universal-express/status.js';
import { statusMap as kongaKxpress } from '../../carriers/konga-kxpress/status.js';
import { statusMap as wooriTaekbae } from '../../carriers/woori-taekbae/status.js';
import { statusMap as warp } from '../../carriers/warp/status.js';
import { statusMap as atcLogistical } from '../../carriers/atc-logistical/status.js';
import { statusMap as chinaAirlinesCargo } from '../../carriers/china-airlines-cargo/status.js';
import { statusMap as airArabiaCargo } from '../../carriers/air-arabia-cargo/status.js';
import { statusMap as srilankanCargo } from '../../carriers/srilankan-cargo/status.js';
import { statusMap as qantasCargo } from '../../carriers/qantas-cargo/status.js';
import { statusMap as qianxiangBox } from '../../carriers/qianxiang-box/status.js';
import { statusMap as hkaExpress } from '../../carriers/hka-express/status.js';
import { statusMap as chijieCrossBorder } from '../../carriers/chijie-cross-border/status.js';
import { statusMap as cntoin } from '../../carriers/cntoin/status.js';
import { statusMap as cnyt } from '../../carriers/cnyt/status.js';
import { statusMap as blueLeopard } from '../../carriers/blue-leopard/status.js';
import { statusMap as lensenInternational } from '../../carriers/lensen-international/status.js';
import { statusMap as maidatong } from '../../carriers/maidatong/status.js';
import { statusMap as cxcExpress } from '../../carriers/cxc-express/status.js';
import { statusMap as jinyueFreight } from '../../carriers/jinyue-freight/status.js';
import { statusMap as minxiangInternational } from '../../carriers/minxiang-international/status.js';
import { statusMap as mingyuLogistics } from '../../carriers/mingyu-logistics/status.js';
import { statusMap as tengxin } from '../../carriers/tengxin/status.js';
import { statusMap as yunwujie } from '../../carriers/yunwujie/status.js';
import { statusMap as aaf } from '../../carriers/aaf/status.js';
import { statusMap as azTraders } from '../../carriers/az-traders/status.js';
import { statusMap as chenhangInternational } from '../../carriers/chenhang-international/status.js';
import { statusMap as tsLines } from '../../carriers/ts-lines/status.js';
import { statusMap as marfret } from '../../carriers/marfret/status.js';
import { statusMap as arkas } from '../../carriers/arkas/status.js';
import { statusMap as seaboardMarine } from '../../carriers/seaboard-marine/status.js';
import { statusMap as pashaHawaii } from '../../carriers/pasha-hawaii/status.js';
import { statusMap as goldStarLine } from '../../carriers/gold-star-line/status.js';
import { statusMap as interparcelUk } from '../../carriers/interparcel-uk/status.js';
import { statusMap as interparcelAu } from '../../carriers/interparcel-au/status.js';
import { statusMap as aquantuo } from '../../carriers/aquantuo/status.js';
import { statusMap as hitCargoNicaragua } from '../../carriers/hit-cargo-nicaragua/status.js';
import { statusMap as dragonflyAu } from '../../carriers/dragonfly-au/status.js';
import { statusMap as ctlGroupPl } from '../../carriers/ctl-group-pl/status.js';
import { statusMap as szctc } from '../../carriers/szctc/status.js';
import { statusMap as luluExpress } from '../../carriers/lulu-express/status.js';
import { statusMap as chengchain } from '../../carriers/chengchain/status.js';
import { statusMap as jykj } from '../../carriers/jykj/status.js';
import { statusMap as jytd } from '../../carriers/jytd/status.js';
import { statusMap as kekeInternational } from '../../carriers/keke-international/status.js';
import { statusMap as xysLogistics } from '../../carriers/xys-logistics/status.js';
import { statusMap as huayutong } from '../../carriers/huayutong/status.js';
import { statusMap as weLogistics } from '../../carriers/we-logistics/status.js';
import { statusMap as meitongda } from '../../carriers/meitongda/status.js';
import { statusMap as wcxex } from '../../carriers/wcxex/status.js';
import { statusMap as rongding } from '../../carriers/rongding/status.js';
import { statusMap as tengyun } from '../../carriers/tengyun/status.js';
import { statusMap as tianzheng } from '../../carriers/tianzheng/status.js';
import { statusMap as huiganwuSupplyChain } from '../../carriers/huiganwu-supply-chain/status.js';
import { statusMap as lionQueen } from '../../carriers/lion-queen/status.js';
import { statusMap as shengtu } from '../../carriers/shengtu/status.js';
import { statusMap as szst } from '../../carriers/szst/status.js';
import { statusMap as ybdexpress } from '../../carriers/ybdexpress/status.js';
import { statusMap as zhenna } from '../../carriers/zhenna/status.js';
import { statusMap as gsmNton } from '../../carriers/gsm-nton/status.js';
import { statusMap as babyxpress } from '../../carriers/babyxpress/status.js';
import { statusMap as agroxpress } from '../../carriers/agroxpress/status.js';
import { statusMap as kawanHantar } from '../../carriers/kawan-hantar/status.js';
import { statusMap as sendyExpress } from '../../carriers/sendy-express/status.js';
import { statusMap as arriival } from '../../carriers/arriival/status.js';
import { statusMap as spcWorldwideExpress } from '../../carriers/spc-worldwide-express/status.js';
import { statusMap as xendnow } from '../../carriers/xendnow/status.js';
import { statusMap as srj } from '../../carriers/srj/status.js';
import { statusMap as ylexp } from '../../carriers/ylexp/status.js';
import { statusMap as uniconExpressUs } from '../../carriers/unicon-express-us/status.js';
import { statusMap as z1Express } from '../../carriers/z1-express/status.js';
import { statusMap as topest } from '../../carriers/topest/status.js';
import { statusMap as huahaiExpress } from '../../carriers/huahai-express/status.js';
import { statusMap as austway } from '../../carriers/austway/status.js';
import { statusMap as jomkirim } from '../../carriers/jomkirim/status.js';
import { statusMap as expeditors } from '../../carriers/expeditors/status.js';
import { statusMap as nextSmartShip } from '../../carriers/next-smart-ship/status.js';
import { statusMap as iqfulfillment } from '../../carriers/iqfulfillment/status.js';
import { statusMap as passTheParcel } from '../../carriers/pass-the-parcel/status.js';
import { statusMap as iberomail } from '../../carriers/iberomail/status.js';
import { statusMap as fstExpress } from '../../carriers/fst-express/status.js';
import { statusMap as tfmxpress } from '../../carriers/tfmxpress/status.js';
import { statusMap as kingDelivery } from '../../carriers/king-delivery/status.js';
import { statusMap as latamYou } from '../../carriers/latam-you/status.js';
import { statusMap as valueway } from '../../carriers/valueway/status.js';
import { statusMap as ddExpress } from '../../carriers/dd-express/status.js';
import { statusMap as yuemaExpress } from '../../carriers/yuema-express/status.js';
import { statusMap as zmcExpress } from '../../carriers/zmc-express/status.js';
import { statusMap as sunson } from '../../carriers/sunson/status.js';
import { statusMap as lingxunLogistics } from '../../carriers/lingxun-logistics/status.js';
import { statusMap as ljs } from '../../carriers/ljs/status.js';
import { statusMap as tongxi } from '../../carriers/tongxi/status.js';
import { statusMap as anhuaInternational } from '../../carriers/anhua-international/status.js';
import { statusMap as xinshiTongda } from '../../carriers/xinshi-tongda/status.js';
import { statusMap as dyjExpress } from '../../carriers/dyj-express/status.js';
import { statusMap as jytwl } from '../../carriers/jytwl/status.js';
import { statusMap as uSpeedExpress } from '../../carriers/u-speed-express/status.js';
import { statusMap as xunTianInternational } from '../../carriers/xun-tian-international/status.js';
import { statusMap as qinhangTransportation } from '../../carriers/qinhang-transportation/status.js';
import { statusMap as hdExpress } from '../../carriers/hd-express/status.js';
import { statusMap as eudore } from '../../carriers/eudore/status.js';
import { statusMap as jingshengxin } from '../../carriers/jingshengxin/status.js';
import { statusMap as hotwms } from '../../carriers/hotwms/status.js';
import { statusMap as hjwl } from '../../carriers/hjwl/status.js';
import { statusMap as bjytsywl } from '../../carriers/bjytsywl/status.js';
import { statusMap as yjsChina } from '../../carriers/yjs-china/status.js';
import { statusMap as abxExpress } from '../../carriers/abx-express/status.js';
import { statusMap as bvcLogistics } from '../../carriers/bvc-logistics/status.js';
import { statusMap as anjiexin56 } from '../../carriers/anjiexin56/status.js';
import { statusMap as annengyuntong } from '../../carriers/annengyuntong/status.js';
import { statusMap as chinastarlogistics } from '../../carriers/chinastarlogistics/status.js';
import { statusMap as hubologistics } from '../../carriers/hubologistics/status.js';
import { statusMap as wlkgo } from '../../carriers/wlkgo/status.js';
import { statusMap as cyxfx } from '../../carriers/cyxfx/status.js';
import { statusMap as hpexpress } from '../../carriers/hpexpress/status.js';
import { statusMap as ztcce } from '../../carriers/ztcce/status.js';
import { statusMap as global99 } from '../../carriers/global99/status.js';
import { statusMap as cloudlogistics365 } from '../../carriers/cloudlogistics365/status.js';
import { statusMap as roh56 } from '../../carriers/roh56/status.js';
import { statusMap as esoway } from '../../carriers/esoway/status.js';
import { statusMap as xiongda } from '../../carriers/xiongda/status.js';
import { statusMap as jdxexpress } from '../../carriers/jdxexpress/status.js';
import { statusMap as buyer1688 } from '../../carriers/buyer1688/status.js';
import { statusMap as zgtux } from '../../carriers/zgtux/status.js';
import { statusMap as chinaqingguan } from '../../carriers/chinaqingguan/status.js';
import { statusMap as overseaex } from '../../carriers/overseaex/status.js';
import { statusMap as shunjie } from '../../carriers/shunjie/status.js';
import { statusMap as usasd } from '../../carriers/usasd/status.js';
import { statusMap as express2global } from '../../carriers/express2global/status.js';
import { statusMap as jdexpressusa } from '../../carriers/jdexpressusa/status.js';
import { statusMap as hye } from '../../carriers/hye/status.js';
import { statusMap as qiaojieInternational } from '../../carriers/qiaojie-international/status.js';
import { statusMap as hyeship } from '../../carriers/hyeship/status.js';
import { statusMap as yhtlogistics } from '../../carriers/yhtlogistics/status.js';
import { statusMap as meixi } from '../../carriers/meixi/status.js';
import { statusMap as anuExpress } from '../../carriers/anu-express/status.js';
import { statusMap as bigexpressAu } from '../../carriers/bigexpress-au/status.js';
import { statusMap as ciciair } from '../../carriers/ciciair/status.js';
import { statusMap as feidaExpress } from '../../carriers/feida-express/status.js';
import { statusMap as itaoExpress } from '../../carriers/itao-express/status.js';
import { statusMap as nztLogistics } from '../../carriers/nzt-logistics/status.js';
import { statusMap as xflyExpress } from '../../carriers/xfly-express/status.js';
import { statusMap as yifanus } from '../../carriers/yifanus/status.js';
import { statusMap as zhongdaExpress } from '../../carriers/zhongda-express/status.js';
import { statusMap as singexpress } from '../../carriers/singexpress/status.js';
import { statusMap as yunfeiExpress } from '../../carriers/yunfei-express/status.js';
import { statusMap as jdiex } from '../../carriers/jdiex/status.js';
import { statusMap as jiachenExpress } from '../../carriers/jiachen-express/status.js';
import { statusMap as longcps } from '../../carriers/longcps/status.js';
import { statusMap as longmaoInternational } from '../../carriers/longmao-international/status.js';
import { statusMap as bester } from '../../carriers/bester/status.js';
import { statusMap as bridgeIntl } from '../../carriers/bridge-intl/status.js';
import { statusMap as dyexpress } from '../../carriers/dyexpress/status.js';
import { statusMap as zsda56 } from '../../carriers/zsda56/status.js';
import { statusMap as ubuy } from '../../carriers/ubuy/status.js';
import { statusMap as bmxps } from '../../carriers/bmxps/status.js';
import { statusMap as sutongst } from '../../carriers/sutongst/status.js';
import { statusMap as hltop } from '../../carriers/hltop/status.js';
import { statusMap as sunspeedy } from '../../carriers/sunspeedy/status.js';
import { statusMap as morelink56 } from '../../carriers/morelink56/status.js';
import { statusMap as zimpost } from '../../carriers/zimpost/status.js';
import { statusMap as fastgo } from '../../carriers/fastgo/status.js';
import { statusMap as greenwayVn } from '../../carriers/greenway-vn/status.js';
import { statusMap as theHumanExpress } from '../../carriers/the-human-express/status.js';
import { statusMap as ubxUk } from '../../carriers/ubx-uk/status.js';
import { statusMap as worldPackage } from '../../carriers/world-package/status.js';
import { statusMap as hart2hartExpress } from '../../carriers/hart2hart-express/status.js';
import { statusMap as flightLogistics } from '../../carriers/flight-logistics/status.js';
import { statusMap as ecourierUk } from '../../carriers/ecourier-uk/status.js';
import { statusMap as abacusExpressLogistics } from '../../carriers/abacus-express-logistics/status.js';
import { statusMap as ceCouriers } from '../../carriers/ce-couriers/status.js';
import { statusMap as despatchPoint } from '../../carriers/despatch-point/status.js';
import { statusMap as bnmLogistics } from '../../carriers/bnm-logistics/status.js';
import { statusMap as eastwestCargo } from '../../carriers/eastwest-cargo/status.js';
import { statusMap as gatewayInternationalUk } from '../../carriers/gateway-international-uk/status.js';
import { statusMap as hrAir } from '../../carriers/hr-air/status.js';
import { statusMap as lcaInternational } from '../../carriers/lca-international/status.js';
import { statusMap as thinkWorldwide } from '../../carriers/think-worldwide/status.js';
import { statusMap as mark3International } from '../../carriers/mark-3-international/status.js';
import { statusMap as minsterWorldwide } from '../../carriers/minster-worldwide/status.js';
import { statusMap as missionExpress } from '../../carriers/mission-express/status.js';
import { statusMap as oneStopLogistics } from '../../carriers/one-stop-logistics/status.js';
import { statusMap as onflightCouriers } from '../../carriers/onflight-couriers/status.js';
import { statusMap as quickshiftUk } from '../../carriers/quickshift-uk/status.js';
import { statusMap as rstDirect } from '../../carriers/rst-direct/status.js';
import { statusMap as superiorLogistics } from '../../carriers/superior-logistics/status.js';
import { statusMap as teamGlobalUk } from '../../carriers/team-global-uk/status.js';
import { statusMap as timeDefiniteLogistics } from '../../carriers/time-definite-logistics/status.js';
import { statusMap as velta } from '../../carriers/velta/status.js';
import { statusMap as rapidDespatch } from '../../carriers/rapid-despatch/status.js';
import { statusMap as nationwideCourierService } from '../../carriers/nationwide-courier-service/status.js';
import { statusMap as impactExpressUk } from '../../carriers/impact-express-uk/status.js';
import { statusMap as performWorldwide } from '../../carriers/perform-worldwide/status.js';
import { statusMap as icrWorldwide } from '../../carriers/icr-worldwide/status.js';
import { statusMap as associatedAirServices } from '../../carriers/associated-air-services/status.js';
import { statusMap as pearlCouriers } from '../../carriers/pearl-couriers/status.js';
import { statusMap as axisGlobalFreight } from '../../carriers/axis-global-freight/status.js';
import { statusMap as expressair } from '../../carriers/expressair/status.js';
import { statusMap as teamAirExpress } from '../../carriers/team-air-express/status.js';
import { statusMap as miracleInternational } from '../../carriers/miracle-international/status.js';
import { statusMap as logixCouriers } from '../../carriers/logix-couriers/status.js';
import { statusMap as deadlineCouriers } from '../../carriers/deadline-couriers/status.js';
import { statusMap as surespeedCouriers } from '../../carriers/surespeed-couriers/status.js';
import { statusMap as ictGb } from '../../carriers/ict-gb/status.js';
import { statusMap as dxPartners } from '../../carriers/dx-partners/status.js';
import { statusMap as zedcarz } from '../../carriers/zedcarz/status.js';
import { statusMap as interCompanyDespatch } from '../../carriers/inter-company-despatch/status.js';
import { statusMap as airwingsIndia } from '../../carriers/airwings-india/status.js';
import { statusMap as diamondLine } from '../../carriers/diamond-line/status.js';
import { statusMap as intimeHr } from '../../carriers/intime-hr/status.js';
import { statusMap as yadex } from '../../carriers/yadex/status.js';
import { statusMap as omgExpress } from '../../carriers/omg-express/status.js';
import { statusMap as tobkk } from '../../carriers/tobkk/status.js';
import { statusMap as tocinda } from '../../carriers/tocinda/status.js';
import { statusMap as dragonfe } from '../../carriers/dragonfe/status.js';
import { statusMap as nanbeiExpress } from '../../carriers/nanbei-express/status.js';
import { statusMap as kalittaAir } from '../../carriers/kalitta-air/status.js';
import { statusMap as turkishCargo } from '../../carriers/turkish-cargo/status.js';
import { statusMap as iagCargo } from '../../carriers/iag-cargo/status.js';
import { statusMap as huaxiaExpress } from '../../carriers/huaxia-express/status.js';
import { statusMap as hongshuExpress } from '../../carriers/hongshu-express/status.js';
import { statusMap as aae } from '../../carriers/aae/status.js';
import { statusMap as gdqwwl } from '../../carriers/gdqwwl/status.js';
import { statusMap as cdxinchen56 } from '../../carriers/cdxinchen56/status.js';
import { statusMap as blex56 } from '../../carriers/blex56/status.js';
import { statusMap as xhf56 } from '../../carriers/xhf56/status.js';
import { statusMap as parcel100 } from '../../carriers/parcel100/status.js';
import { statusMap as dybExpress } from '../../carriers/dyb-express/status.js';
import { statusMap as stwles } from '../../carriers/stwles/status.js';
import { statusMap as xhongda56 } from '../../carriers/xhongda56/status.js';
import { statusMap as kqtwl } from '../../carriers/kqtwl/status.js';
import { statusMap as renyuanwuliu } from '../../carriers/renyuanwuliu/status.js';
import { statusMap as gjsguoji } from '../../carriers/gjsguoji/status.js';
import { statusMap as ks2home } from '../../carriers/ks2home/status.js';
import { statusMap as caifengwl } from '../../carriers/caifengwl/status.js';
import { statusMap as xsb56 } from '../../carriers/xsb56/status.js';
import { statusMap as xmlxswl } from '../../carriers/xmlxswl/status.js';
import { statusMap as mengxiangtong } from '../../carriers/mengxiangtong/status.js';
import { statusMap as huaxintai } from '../../carriers/huaxintai/status.js';
import { statusMap as szhst56 } from '../../carriers/szhst56/status.js';
import { statusMap as xydwl } from '../../carriers/xydwl/status.js';
import { statusMap as flyingparcel } from '../../carriers/flyingparcel/status.js';
import { statusMap as flyking } from '../../carriers/flyking/status.js';
import { statusMap as steadfast } from '../../carriers/steadfast/status.js';
import { statusMap as buffaloEx } from '../../carriers/buffalo-ex/status.js';
import { statusMap as hlyex } from '../../carriers/hlyex/status.js';
import { statusMap as juyuanwuliu } from '../../carriers/juyuanwuliu/status.js';
import { statusMap as qingewuliu } from '../../carriers/qingewuliu/status.js';
import { statusMap as yulongwuliu } from '../../carriers/yulongwuliu/status.js';
import { statusMap as qalwl } from '../../carriers/qalwl/status.js';
import { statusMap as yiluyz } from '../../carriers/yiluyz/status.js';
import { statusMap as chengyangex } from '../../carriers/chengyangex/status.js';
import { statusMap as tcxfx } from '../../carriers/tcxfx/status.js';
import { statusMap as kylm360 } from '../../carriers/kylm360/status.js';
import { statusMap as gdkl } from '../../carriers/gdkl/status.js';
import { statusMap as jiajisong } from '../../carriers/jiajisong/status.js';
import { statusMap as fuliyuan } from '../../carriers/fuliyuan/status.js';
import { statusMap as suyoukd } from '../../carriers/suyoukd/status.js';
import { statusMap as gyjjwl } from '../../carriers/gyjjwl/status.js';
import { statusMap as pengyuntong } from '../../carriers/pengyuntong/status.js';
import { statusMap as rensu56 } from '../../carriers/rensu56/status.js';
import { statusMap as gdjida56 } from '../../carriers/gdjida56/status.js';
import { statusMap as ikyi } from '../../carriers/ikyi/status.js';
import { statusMap as szxpwl } from '../../carriers/szxpwl/status.js';
import { statusMap as auod } from '../../carriers/auod/status.js';
import { statusMap as changwooair } from '../../carriers/changwooair/status.js';
import { statusMap as adiexpress } from '../../carriers/adiexpress/status.js';
import { statusMap as yuansuhy } from '../../carriers/yuansuhy/status.js';
import { statusMap as homecourier } from '../../carriers/homecourier/status.js';
import { statusMap as boxinda } from '../../carriers/boxinda/status.js';
import { statusMap as bgy } from '../../carriers/bgy/status.js';
import { statusMap as shengtongscm } from '../../carriers/shengtongscm/status.js';
import { statusMap as bovo } from '../../carriers/bovo/status.js';
import { statusMap as yinghui } from '../../carriers/yinghui/status.js';
import { statusMap as runbail } from '../../carriers/runbail/status.js';
import { statusMap as zhongbang } from '../../carriers/zhongbang/status.js';
import { statusMap as jiachi56 } from '../../carriers/jiachi56/status.js';
import { statusMap as ahgbwl } from '../../carriers/ahgbwl/status.js';
import { statusMap as stonewzealand } from '../../carriers/stonewzealand/status.js';
import { statusMap as fandaguoji } from '../../carriers/fandaguoji/status.js';
import { statusMap as laPosteTunisienne } from '../../carriers/la-poste-tunisienne/status.js';
import { statusMap as gcx } from '../../carriers/gcx/status.js';
import { statusMap as cupost } from '../../carriers/cupost/status.js';
import { statusMap as polarisTransport } from '../../carriers/polaris-transport/status.js';
import { statusMap as wardTrucking } from '../../carriers/ward-trucking/status.js';
import { statusMap as herculesFreight } from '../../carriers/hercules-freight/status.js';
import { statusMap as orian } from '../../carriers/orian/status.js';
import { statusMap as eCargo } from '../../carriers/e-cargo/status.js';
import { statusMap as uvan } from '../../carriers/uvan/status.js';
import { statusMap as hualihang } from '../../carriers/hualihang/status.js';
import { statusMap as jiehang } from '../../carriers/jiehang/status.js';
import { statusMap as westweg } from '../../carriers/westweg/status.js';
import { statusMap as bel } from '../../carriers/bel/status.js';
import { statusMap as syd } from '../../carriers/syd/status.js';
import { statusMap as xinsu } from '../../carriers/xinsu/status.js';
import { statusMap as tusou } from '../../carriers/tusou/status.js';
import { statusMap as twentyFourCurier } from '../../carriers/24curier/status.js';
import { statusMap as romfour } from '../../carriers/romfour/status.js';
import { statusMap as tceCourier } from '../../carriers/tce-courier/status.js';
import { statusMap as bestCourierRo } from '../../carriers/best-courier-ro/status.js';
import { statusMap as sinapseria } from '../../carriers/sinapseria/status.js';
import { statusMap as intelligentLogistik } from '../../carriers/intelligent-logistik/status.js';
import { statusMap as curiera } from '../../carriers/curiera/status.js';
import { statusMap as fanCourierMd } from '../../carriers/fan-courier-md/status.js';
import { statusMap as mundiExpress } from '../../carriers/mundi-express/status.js';
import { statusMap as maamEnvios } from '../../carriers/maam-envios/status.js';
import { statusMap as rojasExpress } from '../../carriers/rojas-express/status.js';
import { statusMap as altcampExpress } from '../../carriers/altcamp-express/status.js';
import { statusMap as sitraEs } from '../../carriers/sitra-es/status.js';
import { statusMap as fiscourier } from '../../carriers/fiscourier/status.js';
import { statusMap as trablisaExpres } from '../../carriers/trablisa-expres/status.js';
import { statusMap as logisticaAlatec } from '../../carriers/logistica-alatec/status.js';
import { statusMap as paqline } from '../../carriers/paqline/status.js';
import { statusMap as kilbourne } from '../../carriers/kilbourne/status.js';
import { statusMap as fozPost } from '../../carriers/foz-post/status.js';
import { statusMap as interCourier } from '../../carriers/inter-courier/status.js';
import { statusMap as ranExpress } from '../../carriers/ran-express/status.js';
import { statusMap as rrExpressSg } from '../../carriers/rr-express-sg/status.js';
import { statusMap as cristaoShipping } from '../../carriers/cristao-shipping/status.js';
import { statusMap as rafPh } from '../../carriers/raf-ph/status.js';
import { statusMap as lymans } from '../../carriers/lymans/status.js';
import { statusMap as exigentExpress } from '../../carriers/exigent-express/status.js';
import { statusMap as cla } from '../../carriers/cla/status.js';
import { statusMap as classPackage } from '../../carriers/class-package/status.js';
import { statusMap as aiya } from '../../carriers/aiya/status.js';
import { statusMap as knl } from '../../carriers/knl/status.js';
import { statusMap as yuex } from '../../carriers/yuex/status.js';
import { statusMap as makeFly } from '../../carriers/make-fly/status.js';
import { statusMap as gox } from '../../carriers/gox/status.js';
import { statusMap as hstExpress } from '../../carriers/hst-express/status.js';
import { statusMap as ausdirect } from '../../carriers/ausdirect/status.js';
import { statusMap as huaweiYinxiang } from '../../carriers/huawei-yinxiang/status.js';
import { statusMap as jiahao } from '../../carriers/jiahao/status.js';
import { statusMap as octopusLogistics } from '../../carriers/octopus-logistics/status.js';
import { statusMap as ecgExpress } from '../../carriers/ecg-express/status.js';
import { statusMap as ecgo } from '../../carriers/ecgo/status.js';
import { statusMap as emaLogistics } from '../../carriers/ema-logistics/status.js';
import { statusMap as fanglian } from '../../carriers/fanglian/status.js';
import { statusMap as hongxingExpress } from '../../carriers/hongxing-express/status.js';
import { statusMap as eFunLogistics } from '../../carriers/e-fun-logistics/status.js';
import { statusMap as hanbang } from '../../carriers/hanbang/status.js';
import { statusMap as huiyangda } from '../../carriers/huiyangda/status.js';
import { statusMap as cceExpress } from '../../carriers/cce-express/status.js';
import { statusMap as yuanzk } from '../../carriers/yuanzk/status.js';
import { statusMap as chuanshanjia } from '../../carriers/chuanshanjia/status.js';
import { statusMap as cargobus } from '../../carriers/cargobus/status.js';
import { statusMap as kurerAs } from '../../carriers/kurer-as/status.js';
import { statusMap as a3Transport } from '../../carriers/a3-transport/status.js';
import { statusMap as alftaFrakt } from '../../carriers/alfta-frakt/status.js';
import { statusMap as apolloBudbiler } from '../../carriers/apollo-budbiler/status.js';
import { statusMap as bergenTransportSentral } from '../../carriers/bergen-transport-sentral/status.js';
import { statusMap as blaKurer } from '../../carriers/bla-kurer/status.js';
import { statusMap as brinkTransport } from '../../carriers/brink-transport/status.js';
import { statusMap as emDistribusjon } from '../../carriers/em-distribusjon/status.js';
import { statusMap as hadelandBud } from '../../carriers/hadeland-bud/status.js';
import { statusMap as hurtigGutta } from '../../carriers/hurtig-gutta/status.js';
import { statusMap as hssTransport } from '../../carriers/hss-transport/status.js';
import { statusMap as itide } from '../../carriers/itide/status.js';
import { statusMap as loadmasterNo } from '../../carriers/loadmaster-no/status.js';
import { statusMap as quickTransport } from '../../carriers/quick-transport/status.js';
import { statusMap as smafrakt } from '../../carriers/smafrakt/status.js';
import { statusMap as svennsTransport } from '../../carriers/svenns-transport/status.js';
import { statusMap as tromsoBudbilSentral } from '../../carriers/tromso-budbil-sentral/status.js';
import { statusMap as trobud } from '../../carriers/trobud/status.js';
import { statusMap as varubud } from '../../carriers/varubud/status.js';
import { statusMap as eekLogistikk } from '../../carriers/eek-logistikk/status.js';
import { statusMap as jetExpressEe } from '../../carriers/jet-express-ee/status.js';
import { statusMap as lillebil } from '../../carriers/lillebil/status.js';
import { statusMap as meyership } from '../../carriers/meyership/status.js';
import { statusMap as sandahls } from '../../carriers/sandahls/status.js';
import { statusMap as spedTrans } from '../../carriers/sped-trans/status.js';
import { statusMap as a2bFi } from '../../carriers/a2b-fi/status.js';
import { statusMap as enset } from '../../carriers/enset/status.js';
import { statusMap as haokangwl } from '../../carriers/haokangwl/status.js';
import { statusMap as tongyhang } from '../../carriers/tongyhang/status.js';
import { statusMap as ltexp } from '../../carriers/ltexp/status.js';
import { statusMap as meiyi } from '../../carriers/meiyi/status.js';
import { statusMap as fengchiJiyun } from '../../carriers/fengchi-jiyun/status.js';
import { statusMap as haixinExpress } from '../../carriers/haixin-express/status.js';
import { statusMap as skyjetLogistics } from '../../carriers/skyjet-logistics/status.js';
import { statusMap as yunyiExpress } from '../../carriers/yunyi-express/status.js';
import { statusMap as quanminJiyun } from '../../carriers/quanmin-jiyun/status.js';
import { statusMap as yifengJiyun } from '../../carriers/yifeng-jiyun/status.js';
import { statusMap as miton } from '../../carriers/miton/status.js';
import { statusMap as dpsLogistics } from '../../carriers/dps-logistics/status.js';
import { statusMap as equatorIntl } from '../../carriers/equator-intl/status.js';
import { statusMap as newpackets } from '../../carriers/newpackets/status.js';
import { statusMap as eSuda } from '../../carriers/e-suda/status.js';
import { statusMap as femtoo } from '../../carriers/femtoo/status.js';
import { statusMap as cosmartCargo } from '../../carriers/cosmart-cargo/status.js';
import { statusMap as ctcExpress } from '../../carriers/ctc-express/status.js';
import { statusMap as kerryExpressTw } from '../../carriers/kerry-express-tw/status.js';
import { statusMap as xportel } from '../../carriers/xportel/status.js';
import { statusMap as firstLogistics } from '../../carriers/first-logistics/status.js';
import { statusMap as fimile } from '../../carriers/fimile/status.js';
import { statusMap as magnumTransportation } from '../../carriers/magnum-transportation/status.js';
import { statusMap as internationalBridge } from '../../carriers/international-bridge/status.js';
import { statusMap as atlasAirCargo } from '../../carriers/atlas-air-cargo/status.js';
import { statusMap as peruBoxAir } from '../../carriers/peru-box-air/status.js';
import { statusMap as caribePack } from '../../carriers/caribe-pack/status.js';
import { statusMap as tupaq } from '../../carriers/tupaq/status.js';
import { statusMap as aeropaq } from '../../carriers/aeropaq/status.js';
import { statusMap as ePick } from '../../carriers/e-pick/status.js';
import { statusMap as liftit } from '../../carriers/liftit/status.js';
import { statusMap as reliableLogistics } from '../../carriers/reliable-logistics/status.js';
import { statusMap as otsChile } from '../../carriers/ots-chile/status.js';
import { statusMap as ziegler } from '../../carriers/ziegler/status.js';
import { statusMap as sharf } from '../../carriers/sharf/status.js';
import { statusMap as wizmo } from '../../carriers/wizmo/status.js';
import { statusMap as pallexIt } from '../../carriers/pallex-it/status.js';
import { statusMap as spediamo } from '../../carriers/spediamo/status.js';
import { statusMap as postplus } from '../../carriers/postplus/status.js';
import { statusMap as tdvGroup } from '../../carriers/tdv-group/status.js';
import { statusMap as oxpertaExpress } from '../../carriers/oxperta-express/status.js';
import { statusMap as tuffnells } from '../../carriers/tuffnells/status.js';
import { statusMap as ecCourierNetwork } from '../../carriers/ec-courier-network/status.js';
import { statusMap as nkLogistic } from '../../carriers/nk-logistic/status.js';
import { statusMap as paxy } from '../../carriers/paxy/status.js';
import { statusMap as schoeni } from '../../carriers/schoeni/status.js';
import { statusMap as craneWorldwide } from '../../carriers/crane-worldwide/status.js';
import { statusMap as southwestCargo } from '../../carriers/southwest-cargo/status.js';
import { statusMap as alohaAirCargo } from '../../carriers/aloha-air-cargo/status.js';
import { statusMap as northernAirCargo } from '../../carriers/northern-air-cargo/status.js';
import { statusMap as unionExpress } from '../../carriers/union-express/status.js';
import { statusMap as nege } from '../../carriers/nege/status.js';
import { statusMap as blueskyParcel } from '../../carriers/bluesky-parcel/status.js';
import { statusMap as bftLogistik } from '../../carriers/bft-logistik/status.js';
import { statusMap as totenTransport } from '../../carriers/toten-transport/status.js';
import { statusMap as fennoroad } from '../../carriers/fennoroad/status.js';
import { statusMap as goRush } from '../../carriers/go-rush/status.js';
import { statusMap as annto } from '../../carriers/annto/status.js';
import { statusMap as maxExpressAe } from '../../carriers/max-express-ae/status.js';
import { statusMap as dduExpress } from '../../carriers/ddu-express/status.js';
import { statusMap as aics } from '../../carriers/aics/status.js';
import { statusMap as khubaniAirPack } from '../../carriers/khubani-air-pack/status.js';
import { statusMap as carryFlap } from '../../carriers/carry-flap/status.js';
import { statusMap as espoirer } from '../../carriers/espoirer/status.js';
import { statusMap as ghapex } from '../../carriers/ghapex/status.js';
import { statusMap as onlineWorldwide } from '../../carriers/online-worldwide-logistics/status.js';
import { statusMap as ontaskExpress } from '../../carriers/ontask-express/status.js';
import { statusMap as parceljet } from '../../carriers/parceljet/status.js';
import { statusMap as mvpCourier } from '../../carriers/mvp-courier/status.js';
import { statusMap as pointpack } from '../../carriers/pointpack/status.js';
import { statusMap as jasFbg } from '../../carriers/jas-fbg/status.js';
import { statusMap as geisPl } from '../../carriers/geis-pl/status.js';
import { statusMap as dmExpressMe } from '../../carriers/dm-express-me/status.js';
import { statusMap as courierExpressMalta } from '../../carriers/courier-express-malta/status.js';
import { statusMap as elitPost } from '../../carriers/elit-post/status.js';
import { statusMap as collicare } from '../../carriers/collicare/status.js';
import { statusMap as samus } from '../../carriers/samus/status.js';
import { statusMap as pigeonExpress } from '../../carriers/pigeon-express/status.js';
import { statusMap as transpress } from '../../carriers/transpress/status.js';
import { statusMap as credifin } from '../../carriers/credifin/status.js';
import { statusMap as gleColombia } from '../../carriers/gle-colombia/status.js';
import { statusMap as dimex } from '../../carriers/dimex/status.js';
import { statusMap as nordWheel } from '../../carriers/nord-wheel/status.js';
import { statusMap as cargoPartner } from '../../carriers/cargo-partner/status.js';
import type { CarrierId, Stage } from '../../generated/catalog.js';
import { statusMap as tondaGlobal } from '../../carriers/tonda-global/status.js';
import { statusMap as yha } from '../../carriers/yha/status.js';
import { statusMap as qiantongHk } from '../../carriers/qiantong-hk/status.js';
import { statusMap as redExpress } from '../../carriers/red-express/status.js';
import { statusMap as yuexiLogistics } from '../../carriers/yuexi-logistics/status.js';
import { statusMap as sumxpress } from '../../carriers/sumxpress/status.js';
import { statusMap as yuntor } from '../../carriers/yuntor/status.js';
import { statusMap as potatoship } from '../../carriers/potatoship/status.js';
import { statusMap as ponyExpress } from '../../carriers/pony-express/status.js';
import { statusMap as ouxiangOversize } from '../../carriers/ouxiang-oversize/status.js';
import { statusMap as spectran } from '../../carriers/spectran/status.js';
import { statusMap as blueSkyCourier } from '../../carriers/blue-sky-courier/status.js';
import { statusMap as ecomCare } from '../../carriers/ecom-care/status.js';
import { statusMap as losDoradosCargo } from '../../carriers/los-dorados-cargo/status.js';
import { statusMap as jirehZeAl } from '../../carriers/jireh-ze-al/status.js';
import { statusMap as costaCourier } from '../../carriers/costa-courier/status.js';
import { statusMap as abecargoExpress } from '../../carriers/abecargo-express/status.js';
import { statusMap as extraequipaje } from '../../carriers/extraequipaje/status.js';
import { statusMap as globalexs } from '../../carriers/globalexs/status.js';
import { statusMap as chiaoInternational } from '../../carriers/chiao-international/status.js';
import { statusMap as dingfengShiji } from '../../carriers/dingfeng-shiji/status.js';
import { statusMap as jidi11000miles } from '../../carriers/jidi-11000miles/status.js';
import { statusMap as rsdExpress } from '../../carriers/rsd-express/status.js';
import { statusMap as binchengInternational } from '../../carriers/bincheng-international/status.js';
import { statusMap as mygoInternational } from '../../carriers/mygo-international/status.js';
import { statusMap as yesSpeed } from '../../carriers/yes-speed/status.js';
import { statusMap as jetCargoService } from '../../carriers/jet-cargo-service/status.js';
import { statusMap as purolatorInternational } from '../../carriers/purolator-international/status.js';
import { statusMap as milesExpress } from '../../carriers/miles-express/status.js';
import { statusMap as dpdAr } from '../../carriers/dpd-ar/status.js';
import { statusMap as dpdGroup } from '../../carriers/dpd-group/status.js';
import { statusMap as doordash } from '../../carriers/doordash/status.js';
import { statusMap as ysdPost } from '../../carriers/ysd-post/status.js';
import { statusMap as universal } from '../../providers/status.js';
import { statusMap as peExpress3 } from '../../carriers/3pe-express/status.js';
import { statusMap as adexAl } from '../../carriers/adex-al/parser.js';
import { statusMap as adsIntl } from '../../carriers/ads-intl/parser.js';
import { statusMap as albatomi } from '../../carriers/albatomi/status.js';
import { statusMap as aochenInternational } from '../../carriers/aochen-international/parser.js';
import { statusMap as atcExpress } from '../../carriers/atc-express/parser.js';
import { statusMap as banling } from '../../carriers/banling/parser.js';
import { statusMap as bluebull } from '../../carriers/bluebull/parser.js';
import { statusMap as bqcLogistics } from '../../carriers/bqc-logistics/parser.js';
import { statusMap as chicExpress } from '../../carriers/chic-express/parser.js';
import { statusMap as chinaRailwayExpress } from '../../carriers/china-railway-express/parser.js';
import { statusMap as citytrans } from '../../carriers/citytrans/parser.js';
import { statusMap as cotUy } from '../../carriers/cot-uy/parser.js';
import { statusMap as crcPost } from '../../carriers/crc-post/parser.js';
import { statusMap as crosswin } from '../../carriers/crosswin/parser.js';
import { statusMap as danniao } from '../../carriers/danniao/parser.js';
import { statusMap as dkLogisticsEe } from '../../carriers/dk-logistics-ee/parser.js';
import { statusMap as domesa } from '../../carriers/domesa/parser.js';
import { statusMap as domina } from '../../carriers/domina/parser.js';
import { statusMap as dyloExpress } from '../../carriers/dylo-express/parser.js';
import { statusMap as eacCn } from '../../carriers/eac-cn/parser.js';
import { statusMap as enviopackAr } from '../../carriers/enviopack-ar/parser.js';
import { statusMap as epaka } from '../../carriers/epaka/status.js';
import { statusMap as equatorialSupplyChain } from '../../carriers/equatorial-supply-chain/parser.js';
import { statusMap as fasttrackAr } from '../../carriers/fasttrack-ar/parser.js';
import { statusMap as globexPost } from '../../carriers/globex-post/parser.js';
import { statusMap as hubDelivery } from '../../carriers/hub-delivery/parser.js';
import { statusMap as icsCouriersUa } from '../../carriers/ics-couriers-ua/parser.js';
import { statusMap as infotecServizi } from '../../carriers/infotec-servizi/parser.js';
import { statusMap as jakeluyhtioSuomi } from '../../carriers/jakeluyhtio-suomi/parser.js';
import { statusMap as janaPost } from '../../carriers/jana-post/status.js';
import { statusMap as kimigo } from '../../carriers/kimigo/status.js';
import { statusMap as jetpak } from '../../carriers/jetpak/parser.js';
import { statusMap as laNuovaPosta } from '../../carriers/la-nuova-posta/parser.js';
import { statusMap as mixpakk } from '../../carriers/mixpakk/parser.js';
import { statusMap as moova } from '../../carriers/moova/parser.js';
import { statusMap as ocolchonespack } from '../../carriers/ocolchonespack/parser.js';
import { statusMap as optimusCourier } from '../../carriers/optimus-courier/parser.js';
import { statusMap as patuen } from '../../carriers/patuen/parser.js';
import { statusMap as pdsDirect } from '../../carriers/pds-direct/parser.js';
import { statusMap as pegasusLogistics } from '../../carriers/pegasus-logistics/parser.js';
import { statusMap as penguinBox } from '../../carriers/penguin-box/parser.js';
import { statusMap as ramberg } from '../../carriers/ramberg/parser.js';
import { statusMap as rangel } from '../../carriers/rangel/parser.js';
import { statusMap as redboxMv } from '../../carriers/redbox-mv/parser.js';
import { statusMap as rrsLogistics } from '../../carriers/rrs-logistics/parser.js';
import { statusMap as servipost } from '../../carriers/servipost/parser.js';
import { statusMap as shipwaysIn } from '../../carriers/shipways-in/parser.js';
import { statusMap as shyexpress } from '../../carriers/shyexpress/parser.js';
import { statusMap as sjlExpress } from '../../carriers/sjl-express/parser.js';
import { statusMap as smartpostGenova } from '../../carriers/smartpost-genova/parser.js';
import { statusMap as tapCargo } from '../../carriers/tap-cargo/parser.js';
import { statusMap as tinypack } from '../../carriers/tinypack/parser.js';
import { statusMap as tracopa } from '../../carriers/tracopa/parser.js';
import { statusMap as trailerBridge } from '../../carriers/trailer-bridge/parser.js';
import { statusMap as transExpressLk } from '../../carriers/trans-express-lk/status.js';
import { statusMap as transgoMx } from '../../carriers/transgo-mx/parser.js';
import { statusMap as transnetCouriers } from '../../carriers/transnet-couriers/parser.js';
import { statusMap as udel } from '../../carriers/udel/parser.js';
import { statusMap as veoy } from '../../carriers/veoy/parser.js';
import { statusMap as vestovoy } from '../../carriers/vestovoy/parser.js';
import { statusMap as yatatong } from '../../carriers/yatatong/status.js';
import { statusMap as yoseus } from '../../carriers/yoseus/parser.js';
import { statusMap as yunant } from '../../carriers/yunant/parser.js';
import { statusMap as zipasgo } from '../../carriers/zipasgo/parser.js';
import { statusMap as aeromexicoCargo } from '../../carriers/aeromexico-cargo/status.js';
import { statusMap as aviancaCargo } from '../../carriers/avianca-cargo/status.js';
import { statusMap as kuwaitAirwaysCargo } from '../../carriers/kuwait-airways-cargo/status.js';
import { statusMap as cathayCargo } from '../../carriers/cathay-cargo/status.js';
import { statusMap as gulfAirCargo } from '../../carriers/gulf-air-cargo/status.js';
import { statusMap as saudiaCargo } from '../../carriers/saudia-cargo/status.js';
import { statusMap as unitedAirlinesCargo } from '../../carriers/united-airlines-cargo/status.js';
import { TRANSPORT_FORECAST, transportForecast } from '../status/forecast.js';
import { normalizeStatusWording, statusGapNote, type CarrierStatusMap } from '../status/statusMap.js';
import { CARRIER_DEFINITIONS } from './definitions.js';

/** By adapter: a carrier served by another's adapter, as Delivengo by La Poste's, reads that map. */
export const STATUS_MAPS: Readonly<Record<string, CarrierStatusMap>> = {
  'interparcel-uk': interparcelUk, 'interparcel-au': interparcelAu, aquantuo, 'hit-cargo-nicaragua': hitCargoNicaragua, 'dragonfly-au': dragonflyAu,
  'ctl-group-pl': ctlGroupPl, 'abuja-errands': abujaErrands,
  'manzhouli-yuanhao': manzhouliYuanhao,
  szctc,
  'lulu-express': luluExpress,
  chengchain,
  jykj,
  jytd,
  'keke-international': kekeInternational,
  'xys-logistics': xysLogistics,
  huayutong,
  'we-logistics': weLogistics,
  meitongda,
  wcxex,
  rongding,
  tengyun,
  tianzheng,
  'huiganwu-supply-chain': huiganwuSupplyChain,
  'lion-queen': lionQueen,
  shengtu,
  szst,
  ybdexpress,
  zhenna,
  'gsm-nton': gsmNton,
  babyxpress,
  agroxpress,
  'kawan-hantar': kawanHantar,
  'apm-logistics': apmLogistics, depo, gintracom, 'transglobal-express': transglobalExpress, 'turkon-line': turkonLine, 'hapag-lloyd': hapagLloyd, 'biman-bangladesh': bimanBangladesh, 'tarom-cargo': bimanBangladesh, 'air-algerie-cargo': bimanBangladesh, 'air-astana-cargo': bimanBangladesh, 'pia-cargo': bimanBangladesh, 'vietnam-airlines-cargo': bimanBangladesh, 'azerbaijan-airlines-cargo': bimanBangladesh, 'icelandair-cargo': bimanBangladesh, cargolux, cargologic,
  'copa-airlines-cargo': copaAirlinesCargo,
  'airasia-cargo': airasiaCargo,
  'daytona-express': daytonaExpress,
  'dragonfly-nl': dragonflyNl,
  'numark-transportation': numarkTransportation,
  'jts-express': jtsExpress,
  'mountain-movers': hyperionTms,
  'freightzy': hyperionTms,
  'h-and-f-logistics': hyperionTms,
  'cross-logistics': hyperionTms,
  'kass-logistics': hyperionTms,
  'expedited-logistics': hyperionTms,
  'get-logistics': hyperionTms,
  '1-best-logistics': hyperionTms,
  'transport-express': hyperionTms,
  'associated-logistics-group': hyperionTms,
  'fenichey': hyperionTms,
  'tfww': hyperionTms,
  'polar-express': polarExpress,
  'good-express-us': goodExpressUs,
  'swiss-universal-express': swissUniversalExpress,
  'konga-kxpress': kongaKxpress,
  'woori-taekbae': wooriTaekbae,
  warp,
  'atc-logistical': atcLogistical,
  'china-airlines-cargo': chinaAirlinesCargo,
  'air-france-klm-cargo': airFranceKlmCargo,
  'etihad-cargo': etihadCargo,
  'air-india-cargo': srilankanCargo,
  'air-arabia-cargo': airArabiaCargo,
  airmia,
  'wochi-international': wochiInternational,
  'lianyu-international': lianyuInternational,
  airzeta,
  asiafly,
  'asiana-cargo': asianaCargo,
  'srilankan-cargo': srilankanCargo,
  'virgin-australia-cargo': srilankanCargo,
  'qantas-cargo': qantasCargo,
  'ts-lines': tsLines,
  marfret,
  arkas,
  'seaboard-marine': seaboardMarine,
  'pasha-hawaii': pashaHawaii,
  'gold-star-line': goldStarLine,
  'sarjak-container-lines': sarjakContainerLines, 'ck-line': ckLine, 'vasco-maritime': vascoMaritime, romocean, amass,
  'high-energy-transport': highEnergyTransport, 'ryder-last-mile': ryderLastMile,
  danx, 'bic-logi-service': bicLogiService, unitrade, 's7-cargo': s7Cargo, 'ural-airlines-cargo': uralAirlinesCargo, 'silk-way-west': silkWayWest, 'posta-bez-hranic': postaBezHranic, 'bluecare-express': bluecareExpress, 'brunei-post': bruneiPost, airmee, 'e24metro-ca': e24metroCa, kargolife, 'emo-trans': emoTrans, topparcel, 'usend-chile': usendChile, 'phantom-couriers': phantomCouriers, 'gaint-logistic': gaintLogistic, milaha,
  'ecom-care': ecomCare,
  'blue-sky-courier': blueSkyCourier,
  spectran,
  'wan-hai': wanHai, 'cu-lines': cuLines, 'wanjia-logistics': wanjiaLogistics, kmtc, 'swire-shipping': swireShipping, 'air-inuit': airInuit, 'acpl-cargo': acplCargo, 'jtl-express-id': jtlExpressId, '21-express-id': twentyOneExpress, spedire, spedirecomodo: spedireComodo, 'gk-global-kr': gkGlobalKr, 'global-business-tw': globalBusinessTw,
  'ocean-network-express': oceanNetworkExpress, 'cosco-shipping-lines': coscoShippingLines, oocl, maersk, msc, hmm, zim, 'yang-ming': yangMing,
  'bir-gunde-kargo': birGundeKargo, golilla, 'yol-kargo': yolKargo, matson, 'skif-cargo': skifCargo, 'hi-trans': hiTrans,
  'altex-curier': altexCurier,
  'bm-cargo': bmCargo,
  'cargox': cargoX,
  'bh-posta': bhPosta,
  'hellmann': hellmannStatus,
  'hellmann-pl': hellmannPl,
  'honducor': honducorStatus,
  'neighbour-express': neighbourExpress,
  'netco-post': netcoPost,
  'xls-futar': xlsFutarStatus,
  'the-delivery-group': theDeliveryGroup,
  'thabit-logistics': thabitLogistics,
  'tramaco': tramaco,
  'tej-couriers': tejCouriers,
  'correos-costa-rica': costaRica,
  aeropost,
  'western-bid': westernBid,
  libanpost,
  'liberty-express': libertyExpress,
  'correos-panama': correosPanama,
  'correo-paraguayo': correoParaguayo,
  'jamaica-post': jamaicaPost,
  'inposdom': inposdom,
  'correos-ecuador': correosEcuador,
  'emirates-courier-express': emiratesCourierExpress,
  'om-logistics': omLogistics,
  'ap-cargo': apCargo, 'apd-parcel': apdParcel,
  'carrybee': carrybee,
  'huuneh': huuneh,
  'laser-logistics': laserLogistics,
  'puntopost': puntopost,
  'south-post': southPost,
  flechacarga,
  'flecha-amarilla': flechaAmarilla,
  'forex-cargo-au': forexCargoAu,
  'yandex-delivery': yandexDelivery,
  'amazon-order': amazonOrder,
  'temu-order': temuOrder,
  whatsship: whatsShip,
  'onlog-express': onlogExpress,
  sicepat,
  'ane-logistics': aneLogistics,
  'tci-freight': tciFreight,
  hrx,
  bypost,
  'night-star-express': nightStarExpress,
  'qt-express': qtExpress,
  swissconnect,
  'time-matters': timeMatters,
  'tsb-es': tsbEs,
  daraii,
  '360lion': lion360,
  'memphis-courier': memphisCourier,
  'xpress-logistics-lu': xpressLogisticsLu,
  'zes-express': zesExpress,
  whwdt,
  lerdex,
  sheensync,
  yuanpeng,
  gti,
  yji,
  tuodatong,
  tuomeida,
  'hua-express': huaExpress,
  'rm-logistics': rmLogistics,
  benben,
  'sfyd-express': sfydExpress,
  dpdex,
  'dora-gate': doraGate,
  runforint,
  hgd,
  ywd,
  xingyou,
  yitu,
  torbon,
  longtengus,
  yijiangky,
  'j-and-t-br': jAndTBr, 'j-and-t-my': jAndTMy,
  zheldor,
  'jp-home': jpHome,
  'costco-logistics': costcoLogistics,
  'ftd-nz': ftdNz, 'benniao-express': benniaoExpress, 'best-freight-cn': bestFreightCn, lhtex, polonez, 'v-xpress': vXpress, airspeed, topdelivery, kargoturk, 'karibu-parcels': karibuParcels, tumaboda, expedico, 'professional-couriers': professionalCouriers, 'profit-fields': profitFields, 'lm-parcel': lmParcel, znlogic, 'freightways-global': freightwaysGlobal, 'fxdc-post': fxdcPost, 'frontier-ca': frontierCa, pdu,
  'airways-courier-in': airwaysCourierIn, 'akis-express': akisExpress, 'ambro-express': ambroExpress, 'apg-ecommerce': apgEcommerce, 'bigfoot-express': bigfootExpress, 'biz-courier': bizCourier, cvc,
  diakinisis, 'faster-shipe': fasterShipe, 'first-flight-me': firstFlightMe, 'gbs-broker': gbsBroker, 'herona-express': heronaExpress, 'hop-envios': hopEnvios, interlogistica,
  'intertown-transport': intertownTransport, 'primetime-express': primetimeExpress, 'jkj-express': jkjExpress, 'aptekor-couriers': jkjExpress, 'chf-global-logistics': jkjExpress, 'cloud-logistics-za': jkjExpress, 'courier-solutions-za': jkjExpress, 'cwiq-cargo': jkjExpress, 'dt-solutions': jkjExpress, 'el-express': jkjExpress, 'epx-courier': jkjExpress, 'first-light-couriers': jkjExpress, 'freight-innovations': jkjExpress, 'go-girl-couriers': jkjExpress, 'ict-south-africa': jkjExpress, 'logistics-365': jkjExpress, 'reymar-freight': jkjExpress, 'rhenus-za': jkjExpress, 'seca-international': jkjExpress, 'sem-moving': jkjExpress, 'shalom-express': jkjExpress, 'swe-za': jkjExpress, 'union-freight-services': jkjExpress, 'option-couriers': optionCouriers, 'act-logistics': actLogistics, 'intras-jp': intrasJp, 'jas-worldwide': jasWorldwide, 'king-kong-express': kingKongExpress, lafasta, 'm24-logistics': m24Logistics,
  'moran-transportation': moranTransportation, paxel, 'pxc-pacific': pxcPacific, rayspeed, 'relay-express': relayExpress, 'rhenus-de': rhenusDe, 'rhenus-it': rhenusIt, shipgce, sway, tamex, 'tig-freight': tigFreight,
  'usea-express': useaExpress, 'velocity-express-in': velocityExpressIn, 'wangjing-3cq': wangjing3cq, xindus, 'uof-express': uofExpress, 'delivery-auto': deliveryAuto, 'fastway-za': fastwayZa,
  'gls-ca': glsCa, gollog, 'lex-th': lexTh, 'sentral-cargo': sentralCargo,
  'fez-delivery': fezDelivery,
  'junfeng-international': junfengInternational,
  'shipglobal-us': shipglobalUs,
  'royale-international': royaleInternational,

  'direct-freight-express': directFreightExpress, 'disu-logistics': disuLogistics,
  'qatar-post': qatarPost, qlgj, qqwy, qyun, 'nepal-post': nepalPost, 'wp-ground': wpGround, 'logistics-solution': logisticsSolution, 'quick-fort': quickFort, pasarex, 'russian-post': russianPost, 'surat-kargo': suratKargo, xiangtai,
  '17feia': seventeenFeia, '17post': seventeenPost, '2go': twoGo, '4-72': fourSeventyTwo, '4a-express': fourAExpress, '4sides': fourSides, '5post': fivePost, '7hours-express': sevenHoursExpress, '99minutos': ninetynineMinutos,
  'aaa-cooper': aaaCooper, 'a-duie-pyle': aDuiePyle, 'a-tu-hora-express': aTuHoraExpress, 'a1-post': a1Post, 'ab-courier': abCourier, 'abf-freight': abfFreight, accufrate, 'aci-express-kr': aciExpressKr,
  'acs-courier': acsCourier, 'aex-paraguay': aexParaguay, afimex, 'airpak-express': airpakExpress, airroad, 'latam-cargo': latamCargo, 'ait-worldwide': aitWorldwide, ajex,
  'algerie-poste': algeriePoste, aliexpress, 'allegro-one': allegroOne, alphastline, 'am-home-delivery': amHomeDelivery, 'amalgamated-distribution': amalgamatedDistribution, 'amazon-in': amazonIn, 'amazon-shipping': amazonShipping, 'american-west-express': americanWestExpress, 'custom-companies': customCompanies, amerijet, ampm, 'an-post': anPost, 'anc-delivers': ancDelivers,
  'andesmar-cargas': andesmarCargas, andreani, anjun, anousith, anserx, anteraja, 'apc-overnight': apcOvernight, 'apc-postal-logistics': apcPostalLogistics,
  'apple-express': appleExpress, 'aqx-logistics': aqxLogistics, aquiline, aramex, 'aramex-au': aramexAu,
  'aramex-nz': aramexNz, 'aras-kargo': arasKargo, 'arrow-xl': arrowXl, asendia, 'asl-track': aslTrack, 'asyad-express': asyadExpress, 'atlantic-courier': atlanticCourier, 'ats-healthcare': atsHealthcare, 'australia-post': australiaPost, 'australian-regional-xpress': australianRegionalXpress, 'austrian-post': austrianPost, averitt, aymakan, azerpost, 'azul-cargo': azulCargo, 'bangladesh-post': bangladeshPost,
  'barid-al-maghrib': baridAlMaghrib, barq, belpost, 'bermuda-post': bermudaPost, 'bfe-express': bfeExpress, 'best-express-my': bestExpressMy, 'best-express-th': bestExpressTh, 'best-express-vn': bestExpressVn, 'best-overnite-express': bestOverniteExpress, bestfulfill, 'better-trucks': betterTrucks, 'bex-express': bexExpress, 'bjs-home-delivery': bjsHomeDelivery, blackhaul, blitznow, 'blue-dart': blueDart, 'blue-express': blueExpress, blueex, 'bluegrace-logistics': bluegraceLogistics, bombino, 'booths-logistics': boothsLogistics,
  bookurier, 'border-express': borderExpress, bosta, 'box-now': boxNow, boxc, boxtal, bpost, braspress, brics56, 'global-express-tz': globalExpressTz, 'bring-posten': bringPosten, 'bringer-parcel': bringerParcel, brt, 'bulgarian-posts': bulgarianPosts, bulongguoji, 'burd-delivery': burdDelivery, bussgods, byt,
  byhd, 'c-chez-vous': cChezVous, c3x, cacesa, 'cambodia-post': cambodiaPost, 'canada-post': canadaPost, canpar, cargomini, cargus, 'castle-parcels': castleParcels, castores, cautcurier, 'cbl-logistica': cblLogistica, ccfs, cdek, cdl, celeritas, celero, centex,
  'central-transport': centralTransport, 'ceska-posta': ceskaPosta, 'ceva-logistics': cevaLogistics, chazki, chilexpress, 'china-post': chinaPost,
  'chit-chats': chitChats, chronodiali, chronopost, 'chronopost-ma': chronopostMa, chukou1, 'chunghwa-post': chunghwaPost, chunil, ciblex, citilogistics, 'city-air-express': cityAirExpress, 'city-express-rs': cityExpressRs, 'citylink-express': citylinkExpress, citymail,
  'cj-logistics': cjLogistics, 'cj-packet': cjPacket, cla, 'closer-logistics': closerLogistics, 'cmt-express': cmtExpress, 'cn-express-za': cnExpressZa, cne, cntoin, codexpress, 'colis-prive': colisPrive, colisweb, 'commercive-parcel': commerciveParcel, 'comone-express': comoneExpress, 'connect-couriers': connectCouriers, consegnia, 'conwest-logistics': conwestLogistics, coordinadora,
  'copa-courier': copaCourier, 'cope-sensitive-freight': copeSensitiveFreight, corre, coretrails, coship,
  'correios-br': correiosBr, 'correo-argentino': correoArgentino, 'correo-uruguayo': correoUruguayo, 'correos-bolivia': correosBolivia, 'correos-chile': correosChile, 'correos-cuba': correosCuba, 'correos-de-mexico': correosDeMexico, 'correos-el-salvador': correosElSalvador, 'correos-express': correosExpress, 'correos-guatemala': correosGuatemala, 'correos-spain': correosSpain,
  'courier-center': courierCenter, 'courier-it': courierIt, couriersplease: couriersPlease, 'cruz-del-sur': cruzDelSur, 'cse-russia': cseRussia, 'ctm-messagerie': ctmMessagerie, ctt, 'ctt-express': cttExpress, cttyex,
  'cyprus-post': cyprusPost, 'd-express': dExpress, dachser, 'dai-post': daiPost, 'danske-fragtmaend': danskeFragtmaend, dao, 'datian-logistics': datianLogistics, 'day-ross': dayRoss,
  dayone, 'daylight-transport': daylightTransport, 'dayton-freight': daytonFreight, dealersend, 'dekun-logistics': dekunLogistics, delhivery, delivro, dellin, delnext, deppon, 'der-kurier': derKurier, 'dex-i': dexI, 'dex-pk': dexPk, dhl, 'dhl-ecommerce': dhlEcommerce, 'dhl-ecommerce-es': dhlEcommerceEs, 'dhl-ecommerce-nl': dhlEcommerceNl, 'dhl-ecommerce-pl': dhlEcommercePl, 'dhl-ecommerce-uk': dhlEcommerceUk, 'dhl-express': dhlExpress,
  'dhl-freight': dhlFreight, dhlink, direx, 'dnipro-llc': dniproLlc, dobropost, 'dohrn-transfer': dohrnTransfer, 'domain-logistics': domainLogistics, domex, 'domex-do': domexDo, dongdu, dpd,
  'dpd-at': dpdAt, 'dpd-be': dpdBe, 'dpd-cn': dpdCn, 'dpd-de': dpdDe, 'dpd-fr': dpdFr, 'dpd-hu': dpdHu, 'dpd-ie': dpdIe,
  'dpd-nl': dpdNl, 'dpd-pl': dpdPl, 'dpd-pt': dpdPt, 'dpd-ro': dpdRo, 'dpd-gr': dpdRo, 'dpd-ru': dpdRu, 'dpd-uk': dpdUk, 'dpd-za': dpdZa, dpex, 'dragon-star-curier': dragonStarCurier, drop2shop, dropp, dsv, dtdc, dx, dynalogic,
  'e-commerce-international': eCommerceInternational, 'early-bird': earlyBird, 'easy-mail': easyMail,
  'ecms-express': ecmsExpress, 'ecom-logistics': ecomLogistics, econt, ecparcel, ecoscooting, ecourier, 'ed-post': edPost, 'edi-express': ediExpress,'egypt-post': egyptPost, egxpress, ekart, elta, emile, 'emirates-post': emiratesPost, 'emole-express': emoleExpress, ems, 'ems-vietnam': emsVietnam, 'energia-tk': energiaTk, 'envia-colombia': enviaColombia,
  envialia, 'eparcel-kr': eparcelKr, 'epost-global': epostGlobal, equick, estafeta, estes, 'estes-forwarding': estesForwarding, etomars, 'ets-express': etsExpress, eurodis, 'euroexpress-ba': euroexpressBa, europochta, eushipments,
  'evdemo-lojistik': evdemoLojistik, evri, 'evri-uk': evriUk, evropat, ewe, exelot,
  'exline-kz': exlineKz, exmate, 'express-one': expressOne, 'express-one-bg': expressOneBg, 'fan-courier': fanCourier, 'fan-courier-international': fanCourierInternational, 'fardar-express-lk': fardarExpressLk, 'far-international': farInternational, 'fargo-courier': fargoCourier, 'fargo-uz': fargoUz, fastbox, fastdrop,
  fastfrate, fedex, 'fedex-freight': fedexFreight, 'fedex-international-connect': fedexInternationalConnect, 'fedex-pl': fedexPl, 'feibao-logistics': feibaoLogistics, feima, fermopoint, 'fg-delivery': fgDelivery, 'first-line': firstLine, flickpost, fsqh,
  'flash-express': flashExpress,
  'flash-express-ph': flashExpressPh,
  'flashbird-ca': flashbirdCa,
  fleetex, fleetoptics, fliway, flippost, flipxpress, fmx, followmont, 'fm-transportes': fmTransportes, 'forward-air': forwardAir, 'forza-delivery': forzaDelivery, 'four-px': fourPx, 'four-seasons-fly': fourSeasonsFly, foxpost, 'franch-express': franchExpress, fukuyama, fynex, gaash, garudavega, gati, gdex,
  'gebrueder-weiss': gebruederWeiss, geis, 'gel-express': gelExpress, 'geniki-taxydromiki': geniki, geodis, 'geodis-pl': geodisPl, 'gfs-express': gfsExpress, dealfy: gfsExpress, 'ghana-post': ghanaPost, ghn, 'gig-logistics': gigLogistics, 'global-delivery-network': globalDeliveryNetwork, 'gls-ch': glsCh, 'gls-cz': glsOnline, 'gls-de': glsDe, 'gls-es': glsEs, 'gls-fr': glsFr, 'gls-hu': glsOnline, 'gls-it': glsIt, 'gls-nl': glsNl, 'gls-ro': glsOnline, 'gls-si': glsOnline, 'gls-sk': glsOnline, 'gls-us': glsUs,
  globalpost, 'gms-worldwide': gmsWorldwide, 'go-express': goExpress, go21, 'go-logistics-au': goLogisticsAu, go4, gobolt, gofo, 'gofo-ca': gofoCa, 'gofo-es': gofoEs, 'gofo-fr': gofoFr, 'gofo-it': gofoIt, 'gofo-nl': gofoNl, 'gogo-xpress': gogoXpress,
  'grand-slam-express': grandSlamExpress, 'gruber-logistics': gruberLogistics, 'gs-postbox': gsPostbox, 'gsi-express': gsiExpress, 'gta-airskip': gtaAirskip, 'gtl-goto': gtlGoto, guatex, gzyl,
  hanjin, 'happy-post': happyPost, haypost, hcrd, 'hct-logistics': hctLogistics, hdgj, helthjem, heppner, hepsijet, hermes, 'hermes-at': hermesAt, 'hermes-de': hermesDe, hhh, hitch, hispapost, hjyt, 'home-delivery-team': homeDeliveryTeam, homexpress, 'hongkong-post': hongkongPost, 'hongtai-logistics': hongtaiLogistics, 'horche-global': horcheGlobal,
  horoz, 'hound-express': houndExpress, 'houng-ah-loun': houngAhLoun, hovership, 'hr-parcel': hrParcel, 'hrvatska-posta': hrvatskaPosta, huahan, 'huanyi-international': huanyiInternational, 'huaqi-express': huaqiExpress, 'huaya-express': huayaExpress, huiyu, 'hunter-express': hunterExpress, hytd, hywl,
  'icc-worldwide': iccWorldwide, 'ics-courier': icsCourier, idexpress: idExpress, 'ids-logistik': idsLogistik, iflow, 'ilyang-logis': ilyangLogis, imile,
  'indah-logistik': indahLogistik, 'india-post': indiaPost, inpost, instabox, budbee, instapack, 'integral-pack': integralPack, 'intel-valley': intelValley, intelcom, intereuropa, 'internet-express': internetExpress, interrapidisimo,
  'intex-paketdienst': intexPaketdienst, 'islandwide-express': islandwideExpress, 'israel-post': israelPost, 'j-and-t': jAndT, 'j-and-t-au': jAndTAu, 'j-and-t-de': jAndTDe, 'j-and-t-uk': jAndTUk, 'j-and-t-co': jAndTCo, 'j-and-t-pe': jAndTPe, 'j-and-t-cargo': jntCargo, 'j-and-t-cargo-ph': jntCargoPh,
  'j-and-t-eg': jAndTEg, 'j-and-t-middle-east': jAndTMiddleEast, 'j-and-t-mx': jAndTMx, 'j-and-t-cn': jAndTCn, jadlog, janio, 'japan-post': japanPost, jcex, jch, 'jd-logistics': jdLogistics, jeebly, 'jersey-post': jerseyPost, 'jet-logistic': jetLogistic, 'jetline-couriers': jetlineCouriers, jetizz, jetspeed,
  jgex, jhgj, jiayang, jiayou, jifan, 'jingguang-logistics': jingguangLogistics, jinyuxiang, jitsu, jne, jomalls, 'joom-logistics': joomLogistics, 'jordan-post': jordanPost, jthq, 'jrs-express': jrsExpress, jrt, 'js-express': jsExpress, 'dingxin-yuntong': dingxinYuntong, junhe, jumppoint, 'jumppoint-international': jumppointInternational, 'just-ship-sg': justShipSg, 'flash-courier': flashCourier, 'kanga-services': kangaServices, kazpost, 'kec-ecommerce': kecEcommerce, kex, 'kex-express-hk': kexExpressHk,
  'kit-tk': kitTk, 'komon-express': komonExpress, 'korea-post': koreaPost, 'kolay-gelsin': kolayGelsin, 'kuayuan-express': kuayuanExpress, 'kuehne-nagel': kuehneNagel, 'kuwait-post': kuwaitPost, 'kun-express': kunExpress, kunyoung, kyoungdong, 'kyrgyz-post': kyrgyzPost, 'l-post': lPost, 'la-poste': laPoste,
  'la-poste-burkina-faso': laPosteBurkinaFaso, 'la-poste-senegal': laPosteSenegal, 'laar-courier': laarCourier, labaih,
  'landmark-global': landmarkGlobal, 'last-one-mile-coop': lastOneMileCoop, 'latvijas-pasts': latvijasPasts, 'lbc-express': lbcExpress, 'leda-express': ledaExpress, 'lex-id': lexId, 'lex-my': lexMy, 'leopards-courier': leopardsCourier, lexship, liccardi, 'linear-logistics': linearLogistics,
  'lietuvos-pastas': lietuvosPastas, 'lightning-express': lightningExpress,
  lianpaida, 'lindao-express': lindaoExpress, 'line-clear': lineClear, lingdong, linhan, liuchen, logixtrack, 'lion-parcel': lionParcel, logen, loggi, logisimple, logistiq, logoix, 'loomis-express': loomisExpress,
  'lotte-global': lotteGlobal, 'lx-pantos': lxPantos, 'm-and-p': mAndP, 'm-one': mOne, 'madhur-courier': madhurCourier, 'magic-trans': magicTrans, 'magyar-posta': magyarPosta, mailamericas, 'mailplus-au': mailplusAu, mainfreight,
  'maersk-ecommerce': maerskEcommerce, 'makati-express': makatiExpress, makizto, maltapost, mandae, 'maritime-ontario': maritimeOntario, 'mark-express': markExpress, 'maruti-air': marutiAir, masspack, matkahuolto, 'mauritius-post': mauritiusPost, 'max-pakket': maxPakket, mayiyinfu,
  'mbe-es': mbeEs, 'mbe-hr': mbeHr, 'mbe-it': mbeIt, 'mds-collivery': mdsCollivery, meest, 'meihoo-pegasus': meihooPegasus, 'meso-global': mesoGlobal, 'messenger-cz': messengerCz, 'metropolitan-warehouse': metropolitanWarehouse, mhi, 'micro-express': microExpress,
  'midland-transport': midlandTransport, 'mng-kargo': mngKargo, 'mondial-relay': mondialRelay, 'mongol-infinity-post': mongolInfinityPost, 'morning-global': morningGlobal, 'mrl-global': mrlGlobal, mrw, mtscn, muser, mylerz, nacex, naqel, nationex,
  'next-level-delivery': nextLevelDelivery, 'nhat-tin': nhatTin, 'nim-express': nimExpress, 'ninja-van': ninjaVan, nipost, 'nippon-express': nipponExpress, 'no-limit': noLimit, noest, 'norsk-global': norskGlobal,
  northline, 'nova-global': novaGlobal, 'nova-poshta': novaPoshta, 'now-couriers': nowCouriers, nox, 'nz-couriers': nzCouriers, 'nz-post': nzPost, 'oak-harbor': oakHarbor, obibox, oca, ocasa, 'ocs-ana': ocsAna, 'ock-cn': ockCn, 'odm-express': odmExpress,
  'old-dominion': oldDominion, 'olva-courier': olvaCourier, omgo, omniva,
  'one-express-au': oneExpressAu, 'one-world-express': oneWorldExpress, onex, ontrac, 'optima-overnight': optimaOvernight, 'orlen-paczka': orlenPaczka, 'osm-worldwide': osmWorldwide, 'overseas-express': overseasExpress, 'ozon-express-ma': ozonExpressMa, 'ozon-logistics': ozonLogistics, paack, 'pack-man': packMan, packeta, packlink, packs, pactic, padtf,
  'parcel-one': parcelOne,
  'paket-cl': paketCl, 'pakistan-post': pakistanPost, palletonline, palletways, 'pandu-logistics': panduLogistics, paperfly, paquetexpress, parcelabc, parcelgrid, parcelpoint, pargo, passport,
  'pathao-courier': pathaoCourier, pbt, 'pcp-express': pcpExpress, 'pcs-logistics-vn': pcsLogisticsVn, 'pdn-express': pdnExpress, peddler,
  'pdq-chile': pdqChile, pecom, pengyou, 'peninsula-truck-lines': peninsulaTruckLines, 'pfc-express': pfcExpress, phlpost, pflogistics, pigeonship, 'piggy-express': piggyExpress, 'pilot-freight': pilotFreight, 'pin-ag': pinAg,
  'pitney-bowes': pitneyBowes, 'pitt-ohio': pittOhio, 'planete-courrier': planeteCourrier, planzer,'poczta-polska': pocztaPolska, 'pos-indonesia': posIndonesia,
  'pos-malaysia': posMalaysia, 'post-haste': postHaste, 'post-luxembourg': postLuxembourg, 'postnet-za': postnetZa, 'posta-faroe': postaFaroe, 'posta-kenya': postaKenya, 'posta-moldovei': postaMoldovei, 'posta-north-macedonia': postaNorthMacedonia, 'posta-romana': postaRomana,
  'posta-shqiptare': postaShqiptare,
  xcargo, skladusa, 'seino-super-express': seinoSuperExpress, 'post-one': postOne, 'post-international': postInternational, 'posta-slovenije': postaSlovenije, 'posta-srbije': postaSrbije, 'posta-uganda': postaUganda, 'poste-italiane': posteItaliane, postex, posti, postlogistics, 'postmedia-parcel-services': postmediaParcelServices,
  postnord, posturinn, ppl, prd, 'precision-deliveries': precisionDeliveries, premo,
  'pro-carrier': proCarrier, 'prompt-xpress': promptXpress, proships, 'pts-worldwide-express': ptsWorldwideExpress, ptt, 'pullman-cargo': pullmanCargo, purolator, 'purolator-freight': purolatorFreight, pwb, 'quantium-solutions': quantiumSolutions,
  'quick-rabbit': quickRabbit, 'quicksilver-sa': quicksilverSa, quiqup, qwintry, raben, 'ram-hand-to-hand': ramHandToHand, recibelo, redpack, redur, 'rex-indonesia': rexIndonesia, redx, 'relais-colis': relaisColis, relaytech,
  rincos, 'riyu-logistics': riyuLogistics, rivigo, 'rl-carriers': rlCarriers, roadrunner, rodonaves, 'rohlig-suus': rohligSuus, 'ross-express': rossExpress, 'rozetka-delivery': rozetkaDelivery, 'royal-express-mm': royalExpressMm, 'royal-mail': royalMail,
  'rpx-indonesia': rpxIndonesia, 'runner-express': runnerExpress, rxo, 'safe-move-express': safeMoveExpress, 'safeway-express-cargo': safewayExpressCargo, sagawa, safexpress, 'sagawa-global': sagawaGlobal, saia, sailpost, sameday, 'sapx-express': sapxExpress,
  'sat-ukraine': satUkraine, 'saudi-post': saudiPost, 'sdh-express': sdhExpress, 'sdk-express': sdkExpress, seino, seko, sendex, sendle, sending, 'sengi-express': sengiExpress, serpost, servientrega, seur, 'sf-express': sfExpress, sfc, shadowfax, 'shaq-express': shaqExpress, shengao, 'shengfeng-logistics': shengfengLogistics, shenshijie, shilianxin, shipa, shipblu, shipbob, shipentegra, shiprocket, 'shipglobal-in': shipglobalIn, 'shipagent-in': shipagentIn, shippit, shipter, shouwu,
  'shree-anjani': shreeAnjani, 'shree-maruti': shreeMaruti, 'singapore-post': singaporePost, 'skroutz-last-mile': skroutzLastMile,
  skybox, skyking, 'skynet-in': skynetIn, 'skynet-sa': skynetSa, 'skynet-worldwide': skynetWorldwide, skypostal, skyquick, 'skyworld-air-cargo': skyworldAirCargo, slgtrax,
  'slovak-parcel-service': slovakParcelService,
  'slovenska-posta': slovenskaPosta, 'smsa-express': smsaExpress, 'smurfs-express': smurfsExpress, 'somali-post': somaliPost, 'south-african-post-office': southAfricanPost,
  'southeastern-freight-lines': southeasternFreightLines,
  'southwestern-motor-transport': southwesternMotorTransport, 'sp-express': spExpress, spaceship, 'spark-kz': sparkKz, 'spee-dee': speeDee, 'speed-and-safe': speedAndSafe, speedaf, speedex, speedpak, speedx, speedy, 'spring-gds': springGds, sptexp, 'spx-br': spxBr, 'spx-id': spxId, 'spx-my': spxMy, 'spx-sg': spxSg,
  'spx-ph': spxPh, 'spx-th': spxTh, 'spx-tw': spxTw, 'spx-vn': spxVn, 'st-courier': stCourier, 'stallion-express': stallionExpress, 'starex-az': starexAz, starken, 'starlinks-global': starlinksGlobal, sto, stone3pl, straightship, 'sundarban-courier': sundarbanCourier, suhu, sunyou, suocang, 'superb-express': superbExpress, 'super-parcel-track': superParcelTrack, 'suteng-express': sutengExpress, swiftx, 'swiss-post': swissPost, 'swiss-post-cargo': swissPostCargo, 'sxw-express': sxwExpress, szendex,
  't-cat': tCat, 't-group': tGroup, takesend, 'tanzania-posts': tanzaniaPosts, 'tas-courier': tasCourier, taxydema, 'taqbin-hk': taqbinHk, 'tcc-co': tccCo, 'tci-express': tciExpress, 'tcs-pakistan': tcsPakistan, tdn, tealca,
  'team-express-ae': teamExpressAe, 'team-global-express': teamGlobalExpress, 'team-worldwide': teamWorldwide, techlink, teleship, 'tfm-express': tfmExpress, 'tforce-freight': tforceFreight, 'tforce-logistics': tforceLogistics,
  'thailand-post': thailandPost, 'the-courier-guy': theCourierGuy, thhy, tiki, tinikaa, tiui, tipsa, tiptop, 'tirupati-courier': tirupatiCourier, 'tmm-express': tmmExpress, 'tmw-express': tmwExpress, tnt, 'tnt-au': tntAu, 'tnt-it': tntIt, 'today-kr': todayKr, tonami, 'top-logistics-au': topLogisticsAu, toptrans, topyou, 'tp-logistics-th': tpLogisticsTh, torrestir, 'total-express': totalExpress, 'total-transportation': totalTransportation, toyou,
  'trackings-ge': trackingsGe, trackon, 'tracx-logis': tracxLogis, 'un-line': unLine, postaplus, 'maple-logistics': mapleLogistics, 'triton-express': tritonExpress, daiichi, 'hey-couriers': heyCouriers, 'ncs-courier': ncsCourier, jlog, 'sbs-sokuhai': sbsSokuhai, pickupp, 'pickupp-sg': pickuppSg, qtrack, 'trans-o-flex': transOFlex, transaher, transnatur, transcorp, transmission, 'trendyol-express': trendyolExpress, trusk, tsjy, trunkrs, 'tst-cf-express': tstCfExpress, 'ttk-europe': ttkEurope, tufesa, 'tws-express': twsExpress,
  'ubi-smart-parcel': ubiSmartParcel, 'ukp-worldwide': ukpWorldwide, ukrposhta, unieuro,
  'united-delivery-service': unitedDeliveryService, uniuni, 'unipost-express': unipostExpress, upaya, ups, 'ural-express': uralExpress, urbano, 'urbano-ar': urbanoAr, urvaam, usps,
  'uzbekistan-post': uzbekistanPost, valmo, 'vasp-expresso': vaspExpresso, vdtrack, veho, veloces, venipak, 'via-cargo': viaCargo, viadireta, viapost, 'viet-an-express': vietAnExpress, 'viettel-post': viettelPost, 'vitran-express': vitranExpress, vnlin, vnpost,
  vimenpaq, 'vinted-go': vintedGo, vipex, vozovoz, 'vrl-logistics': vrlLogistics, 'vt-freight-express': vtFreightExpress, vyang, wahana, walmart, wanbexpress, wedo, 'we-world-express': weWorldExpress, 'western-post': westernPost, whistl, 'whiz-delivery': whizDelivery, wiio, winit, 'wld-express': wldExpress, wokexp, wooliiporter, 'x-express-rs': xExpressRs, 'xde-logistics': xdeLogistics, xdp, xgs, 'xinghe-freight': xingheFreight, xingyunyi, xlcourier, 'xpo-ltl': xpoLtl, 'xpress-courier-link': xpressCourierLink, xpressbees, 'xs-express': xsExpress, 'xyl-ships': xylShips,
  'jet-global': jetGlobal,
  'srh-express': srhExpress,
  yalidine, yamato, yanwen, 'yaoqi-logistics': yaoqiLogistics, ycex, 'ycs-logistics': ycsLogistics, ydh, 'yilong-logistics': yilongLogistics, 'yibai-supply-chain': yibaiSupplyChain, ywycgj, zjhcexp, 'youbang-express': youbangExpress, yto, yunexpress, yunda, yusuda, 'yuxin-logistics': yuxinLogistics, 'hainan-airlines-cargo': hainanAirlinesCargo, ywbz, ywe, yypost, zto, 'zto-freight': ztoFreight, 'zto-international': ztoInternational,
  'yurtici-kargo': yurticiKargo, zajel, zajil, zecheng, zeleris, 'zhongzhou-logistics': zhongzhouLogistics, 'zoom-ve': zoomVe, 'zr-express': zrExpress, zxsy,
  'bob-go': bobGo, 'melhor-envio': melhorEnvio, dypaq, navex, 'x-trac': xTrac, 'big-smart': bigSmart, deliveright, 'pelican-express': pelicanExpress,
  'a-hartrodt': aHartrodt, 'air-europa-cargo': airEuropaCargo, navlungo, genei, parcel2go, 'ots-astracon': otsAstracon,
  'cesco-logistics': cescoLogistics, 'rosalia-express': rosaliaExpress, 'icasa-cargo': icasaCargo, 'flow-progressive-logistics': flowProgressiveLogistics, parcelninja, cootranstame, paqmex, 'astral-aviation': astralAviation, 'skynet-pk': skynetPk, 'ibex-express-bo': ibexExpressBo, 'ibuy-logistics': ibuyLogistics, 'wto-logistics': wtoLogistics, redecarga, 'paqueteria-vencedor': paqueteriaVencedor,
  'sendy-express': sendyExpress,
  arriival,
  'spc-worldwide-express': spcWorldwideExpress, xendnow,
  srj, ylexp,
  'unicon-express-us': uniconExpressUs,
  'z1-express': z1Express, topest, austway, 'huahai-express': huahaiExpress,
  jomkirim,
  expeditors,
  'next-smart-ship': nextSmartShip,
  iqfulfillment,
  'pass-the-parcel': passTheParcel,
  iberomail,
  'fst-express': fstExpress,
  tfmxpress,
  'king-delivery': kingDelivery,
  'latam-you': latamYou,
  valueway,
  'dd-express': ddExpress,
  'yuema-express': yuemaExpress,
  'zmc-express': zmcExpress,
  sunson,
  'lingxun-logistics': lingxunLogistics,
  ljs,
  tongxi,
  'anhua-international': anhuaInternational,
  'xinshi-tongda': xinshiTongda,
  'dyj-express': dyjExpress,
  jytwl,
  'u-speed-express': uSpeedExpress,
  'xun-tian-international': xunTianInternational,
  'qinhang-transportation': qinhangTransportation,
  'hd-express': hdExpress,
  eudore,
  jingshengxin,
  hotwms,
  hjwl,
  bjytsywl,
  'yjs-china': yjsChina,
  'abx-express': abxExpress,
  'bvc-logistics': bvcLogistics,
  anjiexin56,
  annengyuntong,
  chinastarlogistics,
  hubologistics,
  wlkgo,
  cyxfx,
  hpexpress,
  ztcce,
  global99,
  cloudlogistics365,
  roh56,
  esoway,
  xiongda,
  jdxexpress,
  buyer1688,
  zgtux,
  chinaqingguan,
  overseaex,
  shunjie,
  usasd,
  express2global,
  jdexpressusa,
  hye,
  'qiaojie-international': qiaojieInternational,
  hyeship,
  yhtlogistics,
  meixi,
  'anu-express': anuExpress,
  'bigexpress-au': bigexpressAu,
  ciciair,
  'feida-express': feidaExpress,
  'istore-isend': istoreIsend,
  'itao-express': itaoExpress,
  'nzt-logistics': nztLogistics,
  'xfly-express': xflyExpress,
  yifanus,
  'zhongda-express': zhongdaExpress,
  singexpress,
  'yunfei-express': yunfeiExpress,
  jdiex,
  'jiachen-express': jiachenExpress,
  longcps,
  'longmao-international': longmaoInternational,
  bester, 'bridge-intl': bridgeIntl,
  dyexpress,
  zsda56,
  ubuy,
  bmxps,
  sutongst,
  hltop,
  sunspeedy,
  morelink56,
  zimpost,
  fastgo,
  'greenway-vn': greenwayVn,
  'the-human-express': theHumanExpress,
  'ubx-uk': ubxUk,
  'world-package': worldPackage,
  'hart2hart-express': hart2hartExpress,
  'flight-logistics': flightLogistics,
  'ecourier-uk': ecourierUk,
  'abacus-express-logistics': abacusExpressLogistics,
  'ce-couriers': ceCouriers,
  'despatch-point': despatchPoint,
  'bnm-logistics': bnmLogistics,
  'eastwest-cargo': eastwestCargo,
  'gateway-international-uk': gatewayInternationalUk,
  'hr-air': hrAir,
  'lca-international': lcaInternational,
  'think-worldwide': thinkWorldwide,
  'mark-3-international': mark3International,
  'minster-worldwide': minsterWorldwide,
  'mission-express': missionExpress,
  'one-stop-logistics': oneStopLogistics,
  'onflight-couriers': onflightCouriers,
  'quickshift-uk': quickshiftUk,
  'rst-direct': rstDirect,
  'superior-logistics': superiorLogistics,
  'team-global-uk': teamGlobalUk,
  'time-definite-logistics': timeDefiniteLogistics,
  velta,
  'rapid-despatch': rapidDespatch,
  'nationwide-courier-service': nationwideCourierService,
  'impact-express-uk': impactExpressUk,
  'perform-worldwide': performWorldwide,
  'icr-worldwide': icrWorldwide,
  'associated-air-services': associatedAirServices,
  'pearl-couriers': pearlCouriers,
  'axis-global-freight': axisGlobalFreight,
  expressair,
  'team-air-express': teamAirExpress,
  'miracle-international': miracleInternational,
  'logix-couriers': logixCouriers,
  'deadline-couriers': deadlineCouriers,
  'surespeed-couriers': surespeedCouriers,
  'ict-gb': ictGb,
  'dx-partners': dxPartners,
  zedcarz,
  'inter-company-despatch': interCompanyDespatch,
  'airwings-india': airwingsIndia,
  'diamond-line': diamondLine,
  'intime-hr': intimeHr,
  yadex,
  'omg-express': omgExpress,
  'smart-cargo-express': helgasys,
  'aero-puerta': helgasys,
  'cam-logistics': helgasys,
  'envios-sin-fronteras': helgasys,
  'xoom-cargo': helgasys,
  'go-up-express': helgasys,
  'janak-logistics': helgasys,
  'la-maga-de-los-envios': helgasys,
  'latino-pack': helgasys,
  mascargo: helgasys,
  pidobox: helgasys,
  rapimex: helgasys,
  'servicargo-express': helgasys,
  'the-courier-expert': helgasys,
  yegati: helgasys,
  tobkk,
  tocinda,
  dragonfe,
  'nanbei-express': nanbeiExpress,
  'kalitta-air': kalittaAir,
  'turkish-cargo': turkishCargo,
  'iag-cargo': iagCargo,
  'huaxia-express': huaxiaExpress,
  'hongshu-express': hongshuExpress,
  aae,
  gdqwwl,
  cdxinchen56,
  blex56,
  xhf56,
  parcel100,
  'dyb-express': dybExpress,
  stwles,
  xhongda56,
  kqtwl,
  renyuanwuliu,
  gjsguoji,
  ks2home,
  caifengwl,
  xsb56,
  xmlxswl,
  mengxiangtong,
  huaxintai,
  szhst56,
  xydwl,
  flyingparcel,
  flyking,
  steadfast,
  'buffalo-ex': buffaloEx,
  hlyex,
  juyuanwuliu,
  qingewuliu,
  yulongwuliu,
  qalwl,
  yiluyz,
  chengyangex,
  tcxfx,
  kylm360,
  gdkl,
  jiajisong,
  fuliyuan,
  suyoukd,
  gyjjwl,
  pengyuntong,
  rensu56,
  gdjida56,
  ikyi,
  szxpwl,
  auod,
  changwooair,
  'djoulde-group': djouldeGroup,
  'haba-trans': habaTrans,
  adiexpress,
  yuansuhy,
  homecourier,
  boxinda,
  bgy,
  shengtongscm,
  bovo,
  yinghui,
  runbail,
  zhongbang,
  jiachi56,
  ahgbwl,
  stonewzealand,
  fandaguoji,
  'la-poste-tunisienne': laPosteTunisienne,
  gcx,
  cupost,
  'polaris-transport': polarisTransport,
  kdlepx,
  'eking-express': ekingExpress,
  'xp-courier': xpCourier,
  'icc-courier-gr': iccCourierGr,
  'asap-couriers': asapCouriers,
  'ward-trucking': wardTrucking,
  'hercules-freight': herculesFreight,
  orian,
  'e-cargo': eCargo,
  uvan,
  hualihang,
  jiehang,
  westweg,
  bel,
  syd,
  xinsu,
  tusou,
  '24curier': twentyFourCurier,
  'best-courier-ro': bestCourierRo,
  sinapseria,
  'jh-courier': twentyFourCurier,
  'zoom-curier': twentyFourCurier,
  'qcs-ghana': twentyFourCurier,
  'xd-courier': twentyFourCurier,
  'freeway-couriers': twentyFourCurier,
  'stack-curier': twentyFourCurier,
  strongo: twentyFourCurier,
  'eco-courier': twentyFourCurier,
  romfour,
  'tce-courier': tceCourier,
  'panstar-express': gsmNton,
  'intelligent-logistik': intelligentLogistik,
  curiera,
  'fan-courier-md': fanCourierMd, fanzhirun, 'qqgyl-supply-chain': qqgylSupplyChain,
  'mundi-express': mundiExpress,
  'repack-sierra': mundiExpress,
  'logistica-valdeorras': mundiExpress,
  'tamarindo-express': mundiExpress,
  'gero-group-time': mundiExpress,
  'ronin-envios': mundiExpress,
  vilaolimpica: mundiExpress,
  'ten-mensajeria': mundiExpress,
  'pack-done': mundiExpress,
  mandalop: mundiExpress,
  geacargo: mundiExpress,
  'fwl-cargo': mundiExpress,
  'mensajeria-las-rozas': mundiExpress,
  'daloto-express': mundiExpress,
  'vip-courier': mundiExpress,
  'lm-logistica': mundiExpress,
  'mcm-courier': mundiExpress,
  'tme-logistics-innovation': mundiExpress,
  'cli-express': mundiExpress,
  'variney-logistica': mundiExpress,
  'transporte-urgente-jaen': mundiExpress,
  'lastmille-express': mundiExpress,
  azucourier: mundiExpress,
  'aetos-courier': tasCourier,
  'bcs-courier': tasCourier,
  cityxpress: tasCourier,
  'happy-courier-gr': tasCourier,
  'city-courier-gr': tasCourier,
  'skyex-gr': tasCourier,
  'xpress-freight-management': blackhaul,
  'wpe-freight-services': blackhaul,
  'local-freight': blackhaul,
  'fftm': blackhaul,
  'se-national-transport': blackhaul,
  'casella-express': blackhaul,
  'code-transport': blackhaul,
  'multi-transport-logistics': blackhaul,
  'doble-express-transport': blackhaul,
  'athens-one-courier': tasCourier,
  'ermis-gr': tasCourier,
  'nikolas-express': tasCourier,
  'promed-delivery': promedDelivery,
  'apollo-couriers': promedDelivery,
  'direct-transport': promedDelivery,
  uspack: promedDelivery,
  'smart-delivery-service': promedDelivery,
  '1-800-courier': promedDelivery,
  '5th-dimension-logistix': promedDelivery,
  'a1-sameday': promedDelivery,
  'allied-couriers-and-logistics': promedDelivery,
  'am-plus-services': promedDelivery,
  'ampm-courier': promedDelivery,
  'apollo-messenger-service': promedDelivery,
  angelsxpress: promedDelivery,
  'a-t-delivery': promedDelivery,
  'atlas-express-courier': promedDelivery,
  'a-truck-express': promedDelivery,
  'bee-line-delivery-service': promedDelivery,
  'big-tex-delivery-service': promedDelivery,
  'blue-marble-global-services': promedDelivery,
  'bright-delivery-service': promedDelivery,
  'bullet-courier': promedDelivery,
  'capitol-express-and-warehousing': promedDelivery,
  'cardinal-messenger': promedDelivery,
  'chicago-messenger-service': promedDelivery,
  'courier-now': promedDelivery,
  couriernet: promedDelivery,
  'crosstown-courier-service': promedDelivery,
  'direct-couriers-inc': promedDelivery,
  'qianxiang-box': qianxiangBox,
  'hka-express': hkaExpress,
  'chijie-cross-border': chijieCrossBorder,
  cnyt,
  'blue-leopard': blueLeopard,
  'lensen-international': lensenInternational,
  maidatong,
  'cxc-express': cxcExpress,
  'jinyue-freight': jinyueFreight,
  'minxiang-international': minxiangInternational,
  'mingyu-logistics': mingyuLogistics,
  tengxin,
  yunwujie,
  aaf,
  'az-traders': azTraders,
  'chenhang-international': chenhangInternational,
  'direct-rush': promedDelivery,
  'distribution-solution': promedDelivery,
  'dedicated-logistic-solutions': promedDelivery,
  'dmc-logistics': promedDelivery,
  'derochers-trucking-and-courier-services': promedDelivery,
  'expert-delivery-services': promedDelivery,
  'eastern-medical-courier': promedDelivery,
  'erc-delivery-service': promedDelivery,
  'eveready-express': promedDelivery,
  'ews-logistics': promedDelivery,
  'expak-logistics': promedDelivery,
  'expedient-logistics': promedDelivery,
  'expressit-delivery': promedDelivery,
  'first-delivery-and-logistics': promedDelivery,
  'ftl-express': promedDelivery,
  'fusion-logistics': promedDelivery,
  'granite-state-shuttle-service': promedDelivery,
  'hotline-delivery-systems': promedDelivery,
  'interstate-express-messenger-service': promedDelivery,
  'indy-stealth-logistics': promedDelivery,
  'mercury-service': promedDelivery,
  'mms-courier': promedDelivery,
  'nale-logistics-and-expedite': promedDelivery,
  'next-day-express': promedDelivery,
  'on-time-messenger-service': promedDelivery,
  'penn-star-transport': promedDelivery,
  'power-house-courier': promedDelivery,
  'prestige-delivery-service': promedDelivery,
  'prestige-expeditors': promedDelivery,
  'primetime-delivery-and-warehouse': promedDelivery,
  'priority-dispatch': promedDelivery,
  'gold-cross-courier': promedDelivery,
  'reliable-delivery': promedDelivery,
  'river-city-rush': promedDelivery,
  'route-messengers-of-pennsylvania': promedDelivery,
  'rush-247-courier': promedDelivery,
  'supreme-systems': promedDelivery,
  'transporters-logistics': promedDelivery,
  'velox-express': promedDelivery,
  waltco: promedDelivery,
  'washington-express': promedDelivery,
  'paquexpress-urgente': mundiExpress,
  'maam-envios': maamEnvios,
  'rojas-express': rojasExpress,
  'altcamp-express': altcampExpress,
  'sitra-es': sitraEs,
  fiscourier,
  'trablisa-expres': trablisaExpres,
  'logistica-alatec': logisticaAlatec,
  paqline,
  kilbourne,
  'foz-post': fozPost,
  'inter-courier': interCourier,
  'ran-express': ranExpress, 'rr-express-sg': rrExpressSg,
  'cristao-shipping': cristaoShipping, 'raf-ph': rafPh, lymans,
  'exigent-express': exigentExpress,
  'class-package': classPackage,
  aiya,
  knl,
  yuex,
  'make-fly': makeFly,
  gox,
  'hst-express': hstExpress,
  ausdirect,
  'huawei-yinxiang': huaweiYinxiang,
  jiahao,
  'octopus-logistics': octopusLogistics,
  'ecg-express': ecgExpress,
  ecgo,
  'ema-logistics': emaLogistics,
  fanglian,
  'hongxing-express': hongxingExpress,
  'e-fun-logistics': eFunLogistics,
  hanbang,
  huiyangda,
  yatatong,
  'cce-express': cceExpress,
  yuanzk,
  chuanshanjia,
  cargobus,
  'kurer-as': kurerAs,
  'a3-transport': a3Transport,
  'alfta-frakt': alftaFrakt,
  'apollo-budbiler': apolloBudbiler,
  'bergen-transport-sentral': bergenTransportSentral,
  'bla-kurer': blaKurer,
  'brink-transport': brinkTransport,
  'em-distribusjon': emDistribusjon,
  'hadeland-bud': hadelandBud,
  'hurtig-gutta': hurtigGutta,
  'hss-transport': hssTransport,
  itide,
  'loadmaster-no': loadmasterNo,
  'quick-transport': quickTransport,
  smafrakt,
  'svenns-transport': svennsTransport,
  'tromso-budbil-sentral': tromsoBudbilSentral,
  trobud,
  varubud,
  'eek-logistikk': eekLogistikk,
  'jet-express-ee': jetExpressEe,
  lillebil,
  meyership,
  sandahls,
  'sped-trans': spedTrans,
  'a2b-fi': a2bFi,
  enset,
  haokangwl,
  tongyhang,
  ltexp,
  meiyi,
  'fengchi-jiyun': fengchiJiyun,
  'haixin-express': haixinExpress,
  'skyjet-logistics': skyjetLogistics,
  'yunyi-express': yunyiExpress,
  'quanmin-jiyun': quanminJiyun,
  'yifeng-jiyun': yifengJiyun,
  miton,
  'dps-logistics': dpsLogistics,
  'equator-intl': equatorIntl,
  newpackets,
  'e-suda': eSuda,
  femtoo,
  'cosmart-cargo': cosmartCargo,
  'ctc-express': ctcExpress,
  'kerry-express-tw': kerryExpressTw,
  xportel,
  'first-logistics': firstLogistics,
  fimile,
  'magnum-transportation': magnumTransportation,
  'international-bridge': internationalBridge,
  'atlas-air-cargo': atlasAirCargo,
  'peru-box-air': peruBoxAir,
  'caribe-pack': caribePack,
  tupaq,
  aeropaq,
  'e-pick': ePick,
  liftit,
  'reliable-logistics': reliableLogistics,
  'ots-chile': otsChile,
  ziegler,
  sharf,
  wizmo,
  'pallex-it': pallexIt,
  spediamo,
  postplus,
  'tdv-group': tdvGroup,
  'oxperta-express': oxpertaExpress,
  tuffnells,
  'ec-courier-network': ecCourierNetwork,
  'nk-logistic': nkLogistic,
  paxy,
  schoeni,
  'crane-worldwide': craneWorldwide,
  'southwest-cargo': southwestCargo,
  'aloha-air-cargo': alohaAirCargo,
  'northern-air-cargo': northernAirCargo,
  'union-express': unionExpress,
  nege,
  'bluesky-parcel': blueskyParcel,
  'bft-logistik': bftLogistik,
  'toten-transport': totenTransport,
  fennoroad,
  'go-rush': goRush,
  annto,
  'max-express-ae': maxExpressAe,
  'ddu-express': dduExpress,
  aics,
  'khubani-air-pack': khubaniAirPack,
  'carry-flap': carryFlap,
  espoirer,
  ghapex,
  'online-worldwide-logistics': onlineWorldwide,
  'ontask-express': ontaskExpress,
  parceljet,
  'mvp-courier': mvpCourier,
  pointpack,
  'jas-fbg': jasFbg,
  'geis-pl': geisPl,
  'dm-express-me': dmExpressMe,
  'courier-express-malta': courierExpressMalta,
  'elit-post': elitPost,
  collicare,
  samus,
  'pigeon-express': pigeonExpress,
  transpress,
  credifin,
  'gle-colombia': gleColombia,
  dimex,
  'nord-wheel': nordWheel,
  'cargo-partner': cargoPartner,
  'a-1-delivery': delivro,
  'airport-courier-service': delivro,
  'atl-courier': delivro,
  'charlie-courier': delivro,
  'the-courier-company': delivro,
  'courrier-slr': delivro,
  'dc-courrier': delivro,
  'de-sousa-logistics': delivro,
  'expedite-delivery-system': delivro,
  'intermountain-express': delivro,
  mailpak: delivro,
  'meadowlark-logistics': delivro,
  'urgence-courrier-colis-cargo': delivro,
  novaxpress: delivro,
  pacex: delivro,
  'package-express': delivro,
  'personal-touch-courier': delivro,
  'pronto-delivery': delivro,
  'rs-express': delivro,
  'pace-usa': delivro,
  'adl-delivery': delivro,
  biotrans: delivro,
  'f-and-g-truck-and-crane': delivro,
  'transport-levasse': delivro,
  'data-rush': delivro,
  'quick-messenger-service': delivro,
  'local-transports': delivro,
  'reinke-courier-services': delivro,
  'caduceus-medical-logistics': delivro,
  't-and-t-logistics': delivro,
  deliverdirect,
  kart2door: deliverdirect,
  'deliver-e': deliverdirect,
  'tonda-global': tondaGlobal,
  yha,
  'qiantong-hk': qiantongHk,
  'red-express': redExpress,
  'yuexi-logistics': yuexiLogistics,
  sumxpress,
  yuntor,
  potatoship,
  'pony-express': ponyExpress,
  'ouxiang-oversize': ouxiangOversize,
  'estelar-express': estelarExpress,
  'encargo-360': gelotra,
  'transcarga-berlinas': gelotra,
  trasladarc: gelotra,
  susencargos: gelotra,
  encoenvios: gelotra,
  encolombia: gelotra,
  sumicolcarga: gelotra,
  'los-dorados-cargo': losDoradosCargo,
  'jireh-ze-al': jirehZeAl,
  'costa-courier': costaCourier,
  'abecargo-express': abecargoExpress,
  extraequipaje,
  globalexs,
  'chiao-international': chiaoInternational,
  'dingfeng-shiji': dingfengShiji,
  'jidi-11000miles': jidi11000miles,
  'rsd-express': rsdExpress,
  'bincheng-international': binchengInternational,
  'mygo-international': mygoInternational,
  'yes-speed': yesSpeed,
  'jet-cargo-service': jetCargoService,
  'purolator-international': purolatorInternational,
  'miles-express': milesExpress,
  'dpd-ar': dpdAr,
  doordash,
  'dpd-group': dpdGroup,
  'ysd-post': ysdPost,
  svuum,
  'hop-nhat': hopNhat,
  'ltl-kr': ltlKr,
  'pickup-mtaani': pickupMtaani,
  'suto-logistics': sutoLogistics,
  'suning-logistics': suningLogistics,
  'canada-air-express': canadaAirExpress,
  'xd-express': xdExpress,
  'ark-express': arkExpress,
  '360zebra': zebra360,
  yfhex,
  sgxpress,
  'skynet-fr': skynetFr,
  '3pe-express': peExpress3,
  'adex-al': adexAl,
  'ads-intl': adsIntl,
  albatomi,
  'aochen-international': aochenInternational,
  'atc-express': atcExpress,
  banling,
  bluebull,
  'bqc-logistics': bqcLogistics,
  'chic-express': chicExpress,
  'china-railway-express': chinaRailwayExpress,
  citytrans,
  'cot-uy': cotUy,
  'crc-post': crcPost,
  crosswin,
  danniao,
  'dk-logistics-ee': dkLogisticsEe,
  domesa,
  domina,
  'dylo-express': dyloExpress,
  'eac-cn': eacCn,
  'enviopack-ar': enviopackAr,
  epaka,
  'equatorial-supply-chain': equatorialSupplyChain,
  'fasttrack-ar': fasttrackAr,
  'globex-post': globexPost,
  'hub-delivery': hubDelivery,
  'ics-couriers-ua': icsCouriersUa,
  'infotec-servizi': infotecServizi,
  'jakeluyhtio-suomi': jakeluyhtioSuomi,
  'jana-post': janaPost,
  kimigo,
  jetpak,
  'la-nuova-posta': laNuovaPosta,
  mixpakk,
  moova,
  ocolchonespack,
  'optimus-courier': optimusCourier,
  patuen,
  'pds-direct': pdsDirect,
  'pegasus-logistics': pegasusLogistics,
  'penguin-box': penguinBox,
  ramberg,
  rangel,
  'redbox-mv': redboxMv,
  'rrs-logistics': rrsLogistics,
  servipost,
  'shipways-in': shipwaysIn,
  shyexpress,
  'sjl-express': sjlExpress,
  'smartpost-genova': smartpostGenova,
  'tap-cargo': tapCargo,
  tinypack,
  tracopa,
  'trailer-bridge': trailerBridge,
  'trans-express-lk': transExpressLk,
  'transgo-mx': transgoMx,
  'transnet-couriers': transnetCouriers,
  udel,
  veoy,
  vestovoy,
  yoseus,
  yunant,
  zipasgo,
  'sol-express': solExpress,
  'aeromexico-cargo': aeromexicoCargo,
  'avianca-cargo': aviancaCargo,
  'kuwait-airways-cargo': kuwaitAirwaysCargo,
  'cathay-cargo': cathayCargo,
  'gulf-air-cargo': gulfAirCargo,
  'saudia-cargo': saudiaCargo,
  'united-airlines-cargo': unitedAirlinesCargo,
};

/** The carrier the app files the universal providers' scans under. */
const UNIVERSAL_CARRIER = 'unknown';

/** One scan as the app observed it. */
export interface ObservedStatus {
  /**
   * The catalog carrier that served the scan, the prefix of the app's provider
   * event id: `unknown` for a scan a universal provider relayed.
   */
  readonly carrier: string;
  readonly providerCode?: string | null;
  /** The scan's wording, as the carrier sent it or already normalized. */
  readonly description: string;
}

/**
 * What the carrier's map says about a scan: it gives the scan a stage, it
 * leaves it without one on purpose, or it does not know it.
 */
export type StatusMapAnswer =
  | { readonly kind: 'mapped'; readonly stage: Stage }
  | { readonly kind: 'intentional_gap'; readonly note: string }
  | { readonly kind: 'unknown' };

const UNKNOWN: StatusMapAnswer = { kind: 'unknown' };

/**
 * Whether a carrier's rows can announce a flight or a ship in a layout its map doesn't list: the lines out of China, whose
 * staff type them, and the universal providers that relay them. The last miles abroad don't, so of a parcel's carriers
 * the line is the one that knows such a row.
 */
function announcesTransport(carrier: string): boolean {
  return carrier === UNIVERSAL_CARRIER || (Object.hasOwn(CARRIER_DEFINITIONS, carrier)
    && CARRIER_DEFINITIONS[carrier as CarrierId].countries?.some((country) => country === 'CN' || country === 'HK') === true);
}

function carrierStatusMap(carrier: string): CarrierStatusMap | undefined {
  if (carrier === UNIVERSAL_CARRIER) return universal;
  const adapter = Object.hasOwn(CARRIER_DEFINITIONS, carrier)
    ? CARRIER_DEFINITIONS[carrier as CarrierId].tracking.adapter
    : null;
  return adapter && Object.hasOwn(STATUS_MAPS, adapter) ? STATUS_MAPS[adapter] : undefined;
}

/**
 * What the carrier's map says about one observed scan, keyed as the app keys
 * its observations: carrier, provider code and `normalizeStatusWording`
 * wording. A gap without a code covers only wording that came without one; a
 * gap without wording covers every wording of its code; the map's `gapNote`
 * names the gaps it cannot list, and the day a flight or a ship is expected
 * is one at any line out of China. A scan a universal provider relayed is
 * `mapped` with the stage the providers' reading gives it, as the sync does,
 * and `unknown` when neither its code nor a rule stages it.
 */
/**
 * The stage a carrier's map gives a scan a universal provider relays under the carrier's name, keeping its
 * wording and dropping its code. Only a map that reads such a wording whole answers (`wholeWording`): a keyword
 * reading can mistake a relayed sentence, as Royal Mail's reads a redelivery request as an acceptance.
 */
export function relayedWordingStage(carrier: string, description: string): Stage | undefined {
  const map = carrier === UNIVERSAL_CARRIER ? undefined : carrierStatusMap(carrier);
  const wording = normalizeStatusWording(description);
  return map?.wholeWording && wording ? map.stage(null, wording) : undefined;
}

/**
 * For a carrier whose map reads the scans after a return began as the trip back (`returnTrip`), whether a scan's
 * wording starts it, and the stage of a movement on it: `exception` until the sender has the parcel, or `returned` on
 * a map that never says when the sender does. `ends` tells whether a wording gives the parcel to its recipient after all,
 * by those since the start. Undefined for every other carrier.
 */
export function returnTripOf(carrier: string): {
  starts: (description: string) => boolean; ends?: (description: string, since: readonly string[]) => boolean; stage: 'exception' | 'returned';
} | undefined {
  const map = carrier === UNIVERSAL_CARRIER ? undefined : carrierStatusMap(carrier);
  if (!map?.returnTrip) return undefined;
  const starts = map.startsReturn ?? ((code: string | null, wording: string) => map.stage(code, wording) === 'returned');
  return { stage: map.startsReturn ? 'exception' : 'returned', starts: (description) => {
    const wording = normalizeStatusWording(description);
    return !!wording && starts(null, wording);
  }, ...(map.endsReturn ? { ends: (description, since) => {
    const [scan, ...others] = [description, ...since].map((said) => ({ code: null, wording: normalizeStatusWording(said) }));
    return map.endsReturn!(scan!, others);
  } } : {}) };
}

export function statusMapAnswer(observed: ObservedStatus): StatusMapAnswer {
  const map = carrierStatusMap(observed.carrier);
  const wording = normalizeStatusWording(observed.description);
  if (!wording) return UNKNOWN;
  const code = observed.providerCode || null;
  const stage = map?.stage(code, wording);
  if (stage) return { kind: 'mapped', stage };
  const note = (map && statusGapNote(map, code, wording))
    ?? (announcesTransport(observed.carrier) && transportForecast(wording) ? TRANSPORT_FORECAST : undefined);
  return note ? { kind: 'intentional_gap', note } : UNKNOWN;
}
