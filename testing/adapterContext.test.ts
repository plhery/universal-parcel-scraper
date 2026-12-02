/**
 * Every registered adapter and universal provider honors the caller's
 * `TrackingContext`: an aborted signal starts no request, an abort reaches the
 * requests in flight, and a spent budget ends the lookup and its requests.
 * Each one is driven with every corpus number, with its credential and
 * without, against a transport that never answers (plain HTTP, the browser
 * service and the local browser), in every combination of the two browsers a
 * host can configure, so each number form and each tier is driven where it
 * runs. The budget is driven with one number, since each lookup waits it out.
 * Each adapter of the registry is also dispatched through `trackCarrier` over
 * a transport that refuses every request, and reports that lookup to the
 * host's recorder at most once.
 * A transport that never answers holds a lookup at its first request:
 * `adapterContextSource.test.ts` reads from the source that the requests and
 * the timers after it are written with a signal too.
 */
import { chromium } from 'playwright-core';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { AdapterRegistry, type AdapterEnvironment, type AdapterFactory, type CarrierAdapter, type TrackingContext, type TrackingInput } from '../core/adapter/index.js';
import { trackCarrier } from '../core/adapter/track.js';
import { activeRequirements } from '../core/catalog/index.js';
import { carrierLinkRules } from '../core/catalog/linkRules.js';
import { amazonShareToken } from '../core/catalog/urls.js';
import { carrierTrackingNumber } from '../core/detection/index.js';
import { NOOP_RECORDER, type StepRecorder } from '../core/telemetry/index.js';
import { loadNumberCorpusFiles } from '../core/testing/corpus.js';
import { TrawlClient } from '../core/transport/trawl.js';
import type { CarrierId } from '../generated/catalog.js';
import { REGISTRY } from '../generated/registry.js';
import { adapter as parcelsApp } from '../providers/parcelsapp/adapter.js';
import { adapter as postalNinja } from '../providers/postal-ninja/adapter.js';
import { adapter as seventeenTrack } from '../providers/seventeentrack/adapter.js';
import { adapter as ship24 } from '../providers/ship24/adapter.js';
import type { UniversalTracker } from '../providers/universal.js';
import { adapter as track718 } from '../providers/track718/adapter.js';
import { adapter as upu } from '../providers/upu/adapter.js';

vi.mock('playwright-core', () => ({ chromium: { launch: vi.fn() } }));

/** How long a cancelled lookup has to end. */
const SETTLE_MS = 2_000;
/** Long enough for a lookup to have its first request in flight; every lookup of the registry waits this long once. */
const BUDGET_MS = 10;
/** How long a lookup has to end once its budget is spent. */
const BUDGET_SETTLE_MS = 500;
const HOST_USER_AGENT = 'ConformanceHost/1.0';
/** A browser's own User-Agent, unlike a client that names itself in a `compatible` clause. */
const BROWSER_USER_AGENT = /^Mozilla\/5\.0 \((?!compatible;)/;
/** Carriers whose native guest request builder uses its app's HTTP client identity. */
const APP_USER_AGENT: Readonly<Record<string, string>> = {
  yalidine: 'Yalidine-App-Android',
  'australia-post': 'okhttp/4.12.0', 'egypt-post': 'Dart/3.9 (dart:io)', jne: 'okhttp/4.12.0', 'posta-slovenije': 'MojaPosta/2.5.0 (android)',
  'wan-hai': 'okhttp/4.12.0',
};
const BROWSER_SERVICE = 'http://trawl.invalid';
/**
 * Corpus numbers as recognition is asked about them. It gets no postcode: Colis Privé recognizes a number only with its
 * postcode at the end, which the corpus does not hold. DPD France's HTTP recognition asks only about another DPD unit's
 * fourteen digits, which its corpus does not hold either.
 */
const RECOGNIZED: Readonly<Record<string, (number: string) => string>> = {
  'colis-prive': (number) => `${number}75001`,
  'dpd-fr': (number) => `06${number.replace(/\D/g, '').slice(-12).padStart(12, '0')}`,
};
/** The browsers a host can configure besides plain HTTP. */
interface Browsers { service: boolean; chromium: boolean }
const ENVIRONMENTS: Readonly<Record<string, Browsers>> = {
  'with the browser service and a local Chromium': { service: true, chromium: true },
  'with the browser service alone': { service: true, chromium: false },
  'with a local Chromium alone': { service: false, chromium: true },
  'with neither a browser service nor a local Chromium': { service: false, chromium: false },
};

/**
 * Adapters whose only way to the carrier is a browser, with the browsers that
 * serve them: in an environment with none of those, tracking fails before any
 * request. Every other lookup reaches its transport in every environment.
 */
const BROWSER_ONLY: Readonly<Record<string, readonly (keyof Browsers)[]>> = {
  'first-flight-me': ['service'],
  'correos-costa-rica': ['service'],
  pasarex: ['service'],
  peddler: ['service'],
  'rohlig-suus': ['service'],
  'apm-logistics': ['service'],
  'neighbour-express': ['service'],
  gintracom: ['service'],
  onex: ['service'],
  'transglobal-express': ['service'],
  'magic-trans': ['service'],
  'turkon-line': ['service'],
  'hapag-lloyd': ['service'],
  'biman-bangladesh': ['service'],
  'kuwait-post': ['service'],
  'onlog-express': ['service'],
  'jumppoint-international': ['service'],
  'flash-courier': ['service'],
  paxel: ['service'],
  sicepat: ['service'],
  aeropost: ['service'],
  'western-bid': ['service'],
  'j-and-t-br': ['service'],
  'costco-logistics': ['service'],
  easyship: ['service'],
  'toyou': ['service'],
  'kolay-gelsin': ['service'],
  'zoom-ve': ['service'],
  'fm-transportes': ['service'],
  Track718: ['service'],
  fedex: ['service'], 'magyar-posta': ['service'], 'mondial-relay': ['service'], 'old-dominion': ['chromium'], 'royal-mail': ['chromium'],
  loggi: ['service'], 'azul-cargo': ['service'], 'posta-moldovei': ['service'], 'sf-express': ['service'], swiftx: ['service'], usps: ['service'], 'emirates-post': ['service'], '17TRACK': ['service'],
  'trendyol-express': ['service'],
  'tusk-logistics': ['chromium'],
  'wallenius-wilhelmsen': ['chromium'],
  oocl: ['chromium'],
  maersk: ['chromium'],
  hmm: ['chromium'],
  veho: ['service'],
  mandae: ['service'],
  yunexpress: ['service', 'chromium'], 'Postal Ninja': ['service', 'chromium'],
};
/** Numbers a carrier above tracks over plain HTTP, without its browser. */
const HTTP_NUMBERS: Readonly<Record<string, RegExp>> = { 'mondial-relay': /^FV\d{8}$/ };

const corpus = new Map(loadNumberCorpusFiles().map((file) => [file.carrier, file.records]));
/** Synthetic numbers in the format of a carrier whose corpus has no public number yet. */
const UNSAMPLED: Readonly<Record<string, readonly string[]>> = {
  hrx: ['TRK0000000001'],
  bypost: ['BYP000000001'],
  'night-star-express': ['NSE0000000001'],
  'qt-express': ['QTX0000000001'],
  swissconnect: ['0000S00001'],
  'time-matters': ['S0000001'],
  'tsb-es': ['TSB0000001'],
  daraii: ['DAR000000001'],
  'tmw-express': ['TMW0000001'],
  masspack: ['MP0000000001'],
  'xpress-logistics-lu': ['000000001'],
  'dpd-hu': ['16400000000001'],
  homexpress: ['TMS00000000000'],
  'mongol-infinity-post': ['1000000'],
  'speed-and-safe': ['00000000'],
  'wp-ground': ['WPG0000000001'],
  'logistics-solution': ['LSX000000001'],
  'wangjing-3cq': ['888002000000001'],
  'zhongzhou-logistics': ['ZZ0000000001CN'],
  gofast: ['GOFAST99000025'],
  beiyi: ['BEIYI99000025'],
  'chengda-international': ['CHENGD99000025'],
  dingju: ['DINGJU99000025'],
  haibeitong: ['HAIBEI99000025'],
  huanshi: ['HUANSH99000025'],
  'huanyu-jiamei': ['HUANYU99000025'],
  jiashida: ['JIASHI99000025'],
  nuoyu: ['NUOYU99000025'],
  shanggeng: ['SHANGG99000025'],
  shifeng: ['SHIFEN99000025'],
  sixu: ['SIXU99000025'],
  stong: ['STONG99000025'],
  suer: ['SUER99000025'],
  xianghui: ['XIANGH99000025'],
  xiaojing: ['XIAOJI99000025'],
  xingqian: ['XINGQI99000025'],
  xinyan: ['XINYAN99000025'],
  yamaxun: ['YAMAXU99000025'],
  yingshun: ['YINGSH99000025'],
  'yitai-supply-chain': ['YITAIS99000025'],
  yuetu: ['YUETU99000025'],
  zhenghao: ['ZHENGH99000025'],
  feijiang: ['TEST0000000001'],
  extrans: ['TEST0000000001'],
  huiyangda: ['TEST0000000001'],
  lianhang: ['TEST0000000001'],
  shengyu: ['TEST0000000001'],
  wanxiangyi: ['TEST0000000001'],
  'huasheng-int': ['TEST0000000001'],
  '17exp': ['TEST0000000001'],
  chengxian: ['TEST0000000001'],
  glex: ['TEST0000000001'],
  zhenhang: ['ZHENHA99000025'],
  jianzhan: ['JIANZH99000025'],
  qiangyan: ['QIANGY99000025'],
  'mc-express': ['MCEXPR99000025'],
  scic: ['SCICGL99000025'],
  'vps-logistics': ['VPSLOG99000025'],
  'yixiang-international': ['YIXIAN99000025'],
  'kunshan-dpe': ['KSDPEX99000025'],
  'lvse-international': ['LVSEGJ99000025'],
  'bainian-yuntong': ['BNYTON99000025'],
  'juding-international': ['JUDING99000025'],
  'flying-leopards-express': ['FLYLEO99000025'],
  'chuanhe-international': ['CHUANH99000025'],
  'diwuzhou-international': ['DIWUZH99000025'],
  'taojing-express': ['TAOJIN99000025'],
  'jiedan-logistics': ['JIEDAN99000025'],
  'hongyang-international': ['HONGYA99000025'],
  'beiran-supply-chain': ['BEIRAN99000025'],
  'waikai-international': ['WAIKAI99000025'],
  'shunfeida-international': ['SHUNFE99000025'],
  'lingke-like': ['LINGKE99000025'],
  'x-parcel': ['XPARCE99000025'],
  'blueair-logistics': ['BLUEAI99000025'],
  yuanchuan: ['YUAN9900000025'],
  invete: ['INVT9900000025'],
  'gpl-logistics': ['GPLX9900000025'],
  shuojia: ['SHJA9900000025'],
  logtt: ['LOGT9900000025'],
  'yw-supply-chain': ['TEST0000000001'],
  shennuo: ['TEST0000000001'],
  'zd-express': ['TEST0000000001'],
  'lianke-supply-chain': ['TEST0000000001'],
  'kuaikai-international': ['TEST0000000001'],
  'jitong-express': ['TEST0000000001'],
  nanbotu: ['TEST0000000001'],
  'mega-swift': ['TEST0000000001'],
  'kle-express': ['TEST0000000001'],
  'kuaimei-logistics': ['TEST0000000001'],
  'kuaichuan-international': ['TEST0000000001'],
  lianpaida: ['TEST0000000001'],
  'lingyun-supply-chain': ['TEST0000000001'],
  'ausen-international': ['TEST0000000001'],
  'dage-zhihui': ['TEST0000000001'],
  'dongdi-international': ['TEST0000000001'],
  baiyunda: ['TEST0000000001'],
  'anyida-international': ['TEST0000000001'],
  'bahao-international': ['TEST0000000001'],
  'aolin-international': ['TEST0000000001'],
  'chaoji-baoguo': ['TEST0000000001'],
  'meihuan-international': ['TEST0000000001'],
  'haoyun-international': ['TEST0000000001'],
  'lide-international': ['TEST0000000001'],
  'hangpai-international': ['TEST0000000001'],
  'ruizhan-supply-chain': ['TEST0000000001'],
  'yingfengda-supply-chain': ['TEST0000000001'],
  'xinshi-tongda': ['TEST0000000001'],
  'dafang-international': ['TEST0000000001'],
  xinghongyun: ['TEST0000000001'],
  'huanfang-xingtong': ['TEST0000000001'],
  junyuhang: ['TEST0000000001'],
  'mengtu-supply-chain': ['TEST0000000001'],
  'qihang-tengfei': ['TEST0000000001'],
  'tongda-yuntong': ['TEST0000000001'],
  'yuansheng-ancheng': ['TEST0000000001'],
  'yuteng-worldwide': ['TEST0000000001'],
  'dashu-international': ['TEST0000000001'],
  meiyoutong: ['TEST0000000001'],
  'yuanfeng-international': ['TEST0000000001'],
  'white-dolphin': ['TEST0000000001'],
  baicangda: ['TEST0000000001'],
  xinjiada: ['TEST0000000001'],
  singho: ['TEST0000000001'],
  chrissell: ['TEST0000000001'],
  'star-speed': ['TEST0000000001'],
  shuangzimen: ['TEST0000000001'],
  'xingji-tonglian': ['TEST0000000001'],
  'xuanchen-international': ['TEST0000000001'],
  yitongda: ['TEST0000000001'],
  'zhonghang-supply-chain': ['TEST0000000001'],
  zhiliansheng: ['TEST0000000001'],
  'youke-cross-border': ['TEST0000000001'],
  yongtongcheng: ['TEST0000000001'],
  'lightcone-scm': ['TEST0000000001'],
  shangruiyuan: ['TEST0000000001'],
  'kuajing-express': ['TEST0000000001'],
  'luojie-logistics': ['TEST0000000001'],
  'hexi-international': ['TEST0000000001'],
  'hangzhou-dahuangfeng': ['TEST0000000001'],
  'qinshun-international': ['TEST0000000001'],
  'huayi-lianda': ['TEST0000000001'],
  soonstar: ['TEST0000000001'],
  'supersonic-logistics': ['TEST0000000001'],
  'haizhi-express': ['TEST0000000001'],
  qunxinda: ['TEST0000000001'],
  'jiujiang-international': ['TEST0000000001'],
  'chuanhang-logistics': ['TEST0000000001'],
  'xiaoman-supply-chain': ['TEST0000000001'],
  'xinghai-logistics': ['TEST0000000001'],
  'guangzhou-meihuan': ['TEST0000000001'],
  sunlinkgo: ['TEST0000000001'],
  anhengyou: ['TEST0000000001'],
  quanqiuda: ['TEST0000000001'],
  bohangda: ['TEST0000000001'],
  aoguang: ['TEST0000000001'],
  wensuyi: ['TEST0000000001'],
  'hengyun-cross-border': ['TEST0000000001'],
  'lansheng-logistics': ['TEST0000000001'],
  'panex-wd': ['TEST0000000001'],
  'ruitong-global': ['TEST0000000001'],
  'anshuo-supply-chain': ['TEST0000000001'],
  bailiyang: ['TEST0000000001'],
  'hongxin-international': ['TEST0000000001'],
  'feihong-supply-chain': ['TEST0000000001'],
  ditongda: ['TEST0000000001'],
  hualinsheng: ['TEST0000000001'],
  yiluqihang: ['TEST0000000001'],
  'wuluba-international': ['TEST0000000001'],
  'tanyou-international': ['TEST0000000001'],
  'haozhong-logistics': ['TEST0000000001'],
  zoship: ['TEST0000000001'],
  'duole-trade': ['TEST0000000001'],
  anbeiqi: ['TEST0000000001'],
  'guangzhou-hongshitong': ['TEST0000000001'],
  'xinlian-logistics': ['TEST0000000001'],
  'dongyi-international': ['YWDY9900000025'],
  jaspost: ['TEST0000000001'],
  'yiman-supply-chain': ['TEST0000000001'],
  'benda-logistics': ['TEST0000000001'],
  'saifei-logistics': ['TEST0000000001'],
  'shangliu-supply-chain': ['TEST0000000001'],
  'wochi-international': ['TEST0000000001'],
  'wangtong-freight': ['TEST0000000001'],
  'xingji-hangda': ['TEST0000000001'],
  'huashuo-international': ['TEST0000000001'],
  fanzhirun: ['FZR9900000025'],
  senfan: ['ZJSF9900000025'],
  'huoyou-tianxia': ['HYTX9900000025'],
  'jiewei-international': ['YWGJ9900000025'],
  senlei: ['YWSL9900000025'],
  'weida-international': ['SHWD9900000025'],
  haoyao: ['YWHY9900000025'],
  'yiya-international': ['ZJYY9900000025'],
  zhongsen: ['DGZS9900000025'],
  'shiqi-international': ['ZJSQ9900000025'],
  'libao-tongxu': ['TEST0000000001'],
  'ousu-international': ['TEST0000000001'],
  'qibing-supply-chain': ['TEST0000000001'],
  'yunjiang-logistics': ['TEST0000000001'],
  'raydo-logistics': ['TEST0000000001'],
  'kcs-express': ['TEST0000000001'],
  'ucl-logistics': ['TEST0000000001'],
  'tongzhi-international': ['TEST0000000001'],
  kaishengda: ['TEST0000000001'],
  fanqiangda: ['TEST0000000001'],
  sufan: ['SFN9900000025'],
  'chitu-international': ['TEST0000000001'],
  'changtong-international': ['CTGJ9900000025'],
  'xinyun-international': ['TEST0000000001'],
  ecwharf: ['ECW9900000025'],
  'ama-international': ['AMA9900000025'],
  madrooex: ['MDRX9900000025'],
  jindouyun: ['YWJDY9900000025'],
  'prospera-fortis': ['SZYMJ9900000025'],
  'cangyang-international': ['CYGJ9900000025'],
  'leiyu-international': ['SHLY9900000025'],
  'shoplazza-logistics': ['SPLS9900000025'],
  'jiasu-supply-chain': ['JSGYL9900000025'],
  'youxin-supply-chain': ['YXGYL9900000025'],
  'yisu-supply-chain': ['YWYS9900000025'],
  'pinsheng-international': ['ZJPS9900000025'],
  'baishida-tong': ['TEST0000000001'],
  ouyaxing: ['TEST0000000001'],
  'changanda-international': ['TEST0000000001'],
  'chenghang-international': ['TEST0000000001'],
  'jinchi-supply-chain': ['TEST0000000001'],
  'qianyi-logistics': ['TEST0000000001'],
  sinolinx: ['TEST0000000001'],
  yichengtong: ['TEST0000000001'],
  'huiganwu-supply-chain': ['TEST0000000001'],
  'arbat-logistics': ['TEST0000000001'],
  'huaxi-express': ['TEST0000000001'],
  'yuanhong-supply-chain': ['TEST0000000001'],
  xiangxiangda: ['TEST0000000001'],
  'chaoma-international': ['TEST0000000001'],
  haitaoke: ['TEST0000000001'],
  'jiatu-international': ['TEST0000000001'],
  'kuaixun-supply-chain': ['TEST0000000001'],
  shennanxing: ['TEST0000000001'],
  'yuhong-international': ['TEST0000000001'],
  'bison-logistics': ['TEST0000000001'],
  'dingshang-technology': ['TEST0000000001'],
  'fengda-international': ['TEST0000000001'],
  'aoxing-international': ['TEST0000000001'],
  'tengshun-supply-chain': ['TEST0000000001'],
  hsdex: ['TEST0000000001'],
  'global-speed-link': ['TEST0000000001'],
  'jasing-express': ['TEST0000000001'],
  jiudingtong: ['TEST0000000001'],
  'lousheng-international': ['TEST0000000001'],
  'langteng-supply-chain': ['TEST0000000001'],
  'mingyang-xingju': ['TEST0000000001'],
  owi56: ['TEST0000000001'],
  'qimeng-international': ['TEST0000000001'],
  safida: ['TEST0000000001'],
  huayoutong: ['TEST0000000001'],
  'yulida-international': ['TEST0000000001'],
  'gonggong-supply-chain': ['TEST0000000001'],
  wanguoda: ['TEST0000000001'],
  'tuojie-supply-chain': ['TEST0000000001'],
  xintianyun: ['TEST0000000001'],
  'youhui-supply-chain': ['TEST0000000001'],
  yunhuotong: ['TEST0000000001'],
  'yunsu-supply-chain': ['TEST0000000001'],
  silk56: ['TEST0000000001'],
  'longbiao-logistics': ['TEST0000000001'],
  'jieyou-international': ['TEST0000000001'],
  xinyuanda: ['TEST0000000001'],
  jufeiteng: ['TEST0000000001'],
  'dingxin-yuntong': ['TEST0000000001'],
  'tengyuan-international': ['TEST0000000001'],
  yaleda: ['TEST0000000001'],
  zhiliantong: ['TEST0000000001'],
  'anyun-international': ['TEST0000000001'],
  'hongjun-international': ['TEST0000000001'],
  jinyangsheng: ['TEST0000000001'],
  'lianyu-international': ['TEST0000000001'],
  paisibo: ['TEST0000000001'],
  'hwaton-speed': ['TEST0000000001'],
  'shimian-logistics': ['TEST0000000001'],
  'botai-ruiyang': ['TEST0000000001'],
  'kdgj-express': ['TEST0000000001'],
  'ruichi-supply-chain': ['TEST0000000001'],
  'shunjin-supply-chain': ['TEST0000000001'],
  xiangjieyun: ['TEST0000000001'],
  qianyunfan: ['TEST0000000001'],
  quanyoutong: ['TEST0000000001'],
  'fmd-distribution': ['TEST0000000001'],
  'dedicated-delivery-professionals': ['12345678'],
  'concept-freight': ['12345678'],
  'wcs-distribution': ['12345678'],
  'contact-cartage': ['TEST0000000001'],
  'go-xpressit': ['TEST0000000001'],
  'ips-logistics': ['TEST0000000001'],
  'minimax-express': ['TEST0000000001'],
  'myles-transportation': ['TEST0000000001'],
  'way-services': ['TEST0000000001'],
  'bsp-trans': ['TEST0000000001'],
  'best-yet-express': ['TEST0000000001'],
  'titan-freight-systems': ['TEST0000000001'],
  'double-d-express': ['TEST0000000001'],
  'pavxpress': ['TEST0000000001'],
  'eagle-air-freight': ['TEST0000000001'],
  'crh-transportation': ['TEST0000000001'],
  'ja-frate': ['TEST0000000001'],
  'trans-cal': ['TEST0000000001'],
  'specialized-freight-carriers': ['TEST0000000001'],
  'pace-motor-lines': ['TEST0000000001'],
  'rist-transport': ['TEST0000000001'],
  'cm-forwarding': ['TEST0000000001'],
  'tax-air': ['TEST0000000001'],
  'altimax-courier': ['TEST0000000001'],
  'sun-logistics': ['TEST0000000001'],
  'mountain-movers': ['TEST0000000001'],
  freightzy: ['TEST0000000001'],
  'h-and-f-logistics': ['TEST0000000001'],
  'cross-logistics': ['TEST0000000001'],
  'kass-logistics': ['TEST0000000001'],
  'expedited-logistics': ['TEST0000000001'],
  'get-logistics': ['TEST0000000001'],
  '1-best-logistics': ['TEST0000000001'],
  'transport-express': ['TEST0000000001'],
  'associated-logistics-group': ['TEST0000000001'],
  fenichey: ['TEST0000000001'],
  tfww: ['TEST0000000001'],
  'alto-systems': ['TEST0000000001'],
  'cxi-trucking': ['TEST0000000001'],
  'diversified-transfer-storage': ['TEST0000000001'],
  'gardewine': ['TEST0000000001'],
  'performance-freight': ['TEST0000000001'],
  'stg-ltl': ['TEST0000000001'],
  'national-delivery-systems': ['TEST000001'],
  qingbei: ['TEST0000000001'],
  ldlog: ['TEST0000000001'],
  zhijieda: ['TEST0000000001'],
  'ujd-logistics': ['TEST0000000001'],
  'shanghai-quanna': ['QUANNA99000025'],
  'lf-express': ['LFEXPR99000025'],
  safly: ['SAFLYX9900000025'],
  'yiwu-pengyuan': ['YWPENG9900000025'],
  'zhejiang-yitong': ['ZJYITO9900000025'],
  'aoying-international': ['AOYING9900000025'],
  'fux-international': ['FUXINT9900000025'],
  'huayue-international': ['HUAYUE9900000025'],
  kuaiyitong: ['KUAIYI9900000025'],
  'maifeng-international': ['MAIFEN9900000025'],
  'chenxi-international': ['CHENXI9900000025'],
  'baicheng-bangyun': ['BCBY9900000025'],
  'fangyuan-tongda': ['FYTD9900000025'],
  'paijia-international': ['SZPJ9900000025'],
  'lishunda': ['XMLSD9900000025'],
  'sijie-express': ['YWLJ9900000025'],
  'seven-days-supply-chain': ['CDRD9900000025'],
  'gangjie-kuaikuai': ['GJGJ9900000025'],
  eazport: ['ZYTX9900000025'],
  '3plfulfill': ['YIHONG9900000025'],
  'cnk-express': ['SHXK9900000025'],
  'hongguang-supply-chain': ['ZJXX9900000025'],
  'qianyi-mujie': ['QYMJ9900000025'],
  'hengshu-cloud-warehouse': ['HZHS9900000025'],
  xiangxiqing: ['NBXXQ9900000025'],
  'zhejiang-yiming': ['ZJYM9900000025'],
  'weitong-logistics': ['YWWTX9900000025'],
  'maotouying-international': ['WXCWD9900000025'],
  'jiashuo-international': ['JSGJ9900000025'],
  'yamei-international': ['YAMEI9900000025'],
  'gaodeng-jienuo': ['GDJNEX9900000025'],
  'domain-wide': ['SHYQD9900000025'],
  fengcai: ['FENGCA9900000025'],
  chunhong: ['TEST0000000001'],
  gande: ['TEST0000000001'],
  jinyangcheng: ['TEST0000000001'],
  'leiyi-international': ['TEST0000000001'],
  jiashenghong: ['TEST0000000001'],
  paitongda: ['TEST0000000001'],
  'zhongsheng-international': ['TEST0000000001'],
  'gaoxiang-logistics': ['TEST0000000001'],
  '17post': ['TEST0000000001'],
  shenfengxue: ['TEST0000000001'],
  shenglixin: ['TEST0000000001'],
  'jiaxin-international': ['TEST0000000001'],
  'chengzhi-supply-chain': ['TEST0000000001'],
  'bafang-dingsheng': ['TEST0000000001'],
  'manzhouli-yuanhao': ['TEST0000000001'],
  sinodidi: ['TEST0000000001'],
  slicity: ['TEST0000000001'],
  'rongbang-international': ['TEST0000000001'],
  'zhonghong-yuntong': ['TEST0000000001'],
  'forest-leopard': ['TEST0000000001'],
  aomeng: ['TEST0000000001'],
  halosend: ['TEST0000000001'],
  'youyi-industrial': ['TEST0000000001'],
  edasun: ['TEST0000000001'],
  'siyuan-international': ['TEST0000000001'],
  xindabao: ['TEST0000000001'],
  zhongjiamei: ['TEST0000000001'],
  'mengao-international': ['TEST0000000001'],
  'jiuyou-logistics': ['TEST0000000001'],
  'feishu-supply-chain': ['TEST0000000001'],
  haiwaitong: ['TEST0000000001'],
  'yijin-international': ['TEST0000000001'],
  'minghong-logistics': ['TEST0000000001'],
  'maimai-logistics': ['TEST0000000001'],
  'beijie-international': ['TEST0000000001'],
  'qianhai-bojian': ['TEST0000000001'],
  minfeihang: ['TEST0000000001'],
  'zongheng-tianxia': ['TEST0000000001'],
  'shiji-hualian': ['TEST0000000001'],
  'minya-express': ['TEST0000000001'],
  'monsoon-logistics': ['TEST0000000001'],
  'sitong-international': ['TEST0000000001'],
  'shanghai-wanqing': ['TEST0000000001'],
  'dongnan-nuoda': ['TEST0000000001'],
  'honghui-yuntong': ['TEST0000000001'],
  'wanhui-international': ['TEST0000000001'],
  'yingnuo-supply-chain': ['TEST0000000001'],
  gzfst: ['TEST0000000001'],
  baiyanda: ['TEST0000000001'],
  'boss-express': ['TEST0000000001'],
  lucksoon: ['TEST0000000001'],
  gianspeed: ['TEST0000000001'],
  maxway: ['TEST0000000001'],
  'hanrun-logistics': ['TEST0000000001'],
  blex56: ['2099999990'],
  xhf56: ['2099999990'],
  'krexi-international': ['TEST0000000001'],
  qianliniao: ['TEST0000000001'],
  fujie: ['TEST0000000001'],
  mingyang: ['TEST0000000001'],
  dajuxing: ['TEST0000000001'],
  bsb: ['TEST0000000001'],
  wanjingda: ['TEST0000000001'],
  yifei: ['TEST0000000001'],
  jintaida: ['TEST0000000001'],
  bolai: ['TEST0000000001'],
  junya: ['TEST0000000001'],
  meisheng: ['TEST0000000001'],
  airmia: ['TEST0000000001'],
  kuashisu: ['TEST0000000001'],
  sanmuzi: ['TEST0000000001'],
  weijie: ['TEST0000000001'],
  'xingyao-lianchang': ['TEST0000000001'],
  'hengyuan-jiayun': ['TEST0000000001'],
  rheymah: ['TEST0000000001'],
  'zhongyun-tongda': ['TEST0000000001'],
  'jifei-logistics': ['TEST0000000001'],
  gaohangda: ['TEST0000000001'],
  'tongda-supply-chain': ['TEST0000000001'],
  huicheng: ['TEST0000000001'],
  meijie: ['TEST0000000001'],
  'jiaying-express': ['TEST0000000001'],
  yingtu: ['YINGTU99000025'],
  'hy-express': ['HYEX9900000025'],
  changjun: ['YWCJ9900000025'],
  xwwt: ['XWWT9900000025'],
  'topex-logistics': ['TPEX9900000025'],
  'go-world-express': ['GWEX9900000025'],
  uvan: ['UV0000000001'],
  hualihang: ['HL0000000001'],
  xiangcheng: ['XCEX9900000025'],
  'cel-changda': ['CDEX9900000025'],
  westweg: ['WW0000000001'],
  syd: ['SYD0000000001'],
  xinsu: ['XS0000000001'],
  tusou: ['TUS0000000001'],
  '24curier': ['24C5081736'],
  'best-courier-ro': ['BST60471928'],
  sinapseria: ['SNP3820591'],
  'jh-courier': ['CMTEST0041'],
  'zoom-curier': ['CMTEST0042'],
  'qcs-ghana': ['CMTEST0043'],
  'xd-courier': ['CMTEST0044'],
  'freeway-couriers': ['CMTEST0045'],
  'stack-curier': ['CMTEST0046'],
  strongo: ['CMTEST0047'],
  'eco-courier': ['CMTEST0051'],
  'panstar-express': ['PIEXTEST0051'],
  'intelligent-logistik': ['IL90517342'],
  curiera: ['CUR4061873'],
  'mundi-express': ['A0000990000101260302'],
  'maam-envios': ['A0000990000102260303'],
  'rojas-express': ['A0000990000103260304'],
  'altcamp-express': ['A0000990000104260305'],
  'sitra-es': ['A0000990000105260306'],
  fiscourier: ['A0000990000106260309'],
  'trablisa-expres': ['A0000990000107260310'],
  'logistica-alatec': ['A0000990000108260311'],
  paqline: ['A0000990000109260312'],
  kilbourne: ['A0000990000110260313'],
  'repack-sierra': ['A0000TEST0011'],
  'logistica-valdeorras': ['A0000TEST0012'],
  'tamarindo-express': ['A0000TEST0013'],
  'gero-group-time': ['A0000TEST0014'],
  'ronin-envios': ['A0000TEST0015'],
  vilaolimpica: ['A0000TEST0016'],
  'ten-mensajeria': ['A0000TEST0017'],
  'pack-done': ['A0000TEST0018'],
  mandalop: ['A0000TEST0019'],
  geacargo: ['A0000TEST0020'],
  'fwl-cargo': ['A0000TEST0021'],
  'mensajeria-las-rozas': ['A0000TEST0022'],
  'daloto-express': ['A0000TEST0023'],
  'vip-courier': ['A0000TEST0024'],
  'lm-logistica': ['A0000TEST0025'],
  'mcm-courier': ['A0000TEST0026'],
  'tme-logistics-innovation': ['A0000TEST0027'],
  'cli-express': ['A0000TEST0028'],
  'variney-logistica': ['A0000TEST0029'],
  'transporte-urgente-jaen': ['A0000TEST0030'],
  'lastmille-express': ['A0000TEST0031'],
  azucourier: ['A0000TEST0032'],
  'paquexpress-urgente': ['A0000TEST0033'],
  'aetos-courier': ['PGTEST0001'],
  'bcs-courier': ['PGTEST0002'],
  cityxpress: ['PGTEST0003'],
  'happy-courier-gr': ['PGTEST0004'],
  'city-courier-gr': ['PGTEST0005'],
  'skyex-gr': ['PGTEST0006'],
  'athens-one-courier': ['PGTEST0007'],
  'ermis-gr': ['PGTEST0008'],
  'nikolas-express': ['PGTEST0009'],
  'promed-delivery': ['ZZ40404'],
  'apollo-couriers': ['ZZ40404'],
  'direct-transport': ['ZZ40404'],
  uspack: ['ZZ40404'],
  'smart-delivery-service': ['ZZ40404'],
  '1-800-courier': ['ZZ40404'],
  '5th-dimension-logistix': ['ZZ40404'],
  'a1-sameday': ['ZZ40404'],
  'allied-couriers-and-logistics': ['ZZ40404'],
  'am-plus-services': ['ZZ40404'],
  'ampm-courier': ['ZZ40404'],
  'apollo-messenger-service': ['ZZ40404'],
  angelsxpress: ['ZZ40404'],
  'a-t-delivery': ['ZZ40404'],
  'atlas-express-courier': ['ZZ40404'],
  'a-truck-express': ['ZZ40404'],
  'bee-line-delivery-service': ['ZZ40404'],
  'big-tex-delivery-service': ['ZZ40404'],
  'blue-marble-global-services': ['ZZ40404'],
  'bright-delivery-service': ['ZZ40404'],
  'bullet-courier': ['ZZ40404'],
  'capitol-express-and-warehousing': ['ZZ40404'],
  'cardinal-messenger': ['ZZ40404'],
  'chicago-messenger-service': ['ZZ40404'],
  'courier-now': ['ZZ40404'],
  couriernet: ['ZZ40404'],
  'crosstown-courier-service': ['ZZ40404'],
  'direct-couriers-inc': ['ZZ40404'],
  'direct-rush': ['ZZ40404'],
  'distribution-solution': ['ZZ40404'],
  'dedicated-logistic-solutions': ['ZZ40404'],
  'dmc-logistics': ['ZZ40404'],
  'derochers-trucking-and-courier-services': ['ZZ40404'],
  'expert-delivery-services': ['ZZ40404'],
  'eastern-medical-courier': ['ZZ40404'],
  'erc-delivery-service': ['ZZ40404'],
  'eveready-express': ['ZZ40404'],
  'ews-logistics': ['ZZ40404'],
  'expak-logistics': ['ZZ40404'],
  'expedient-logistics': ['ZZ40404'],
  'expressit-delivery': ['ZZ40404'],
  'first-delivery-and-logistics': ['ZZ40404'],
  'ftl-express': ['ZZ40404'],
  'fusion-logistics': ['ZZ40404'],
  'granite-state-shuttle-service': ['ZZ40404'],
  'hotline-delivery-systems': ['ZZ40404'],
  'interstate-express-messenger-service': ['ZZ40404'],
  'indy-stealth-logistics': ['ZZ40404'],
  'mercury-service': ['ZZ40404'],
  'mms-courier': ['ZZ40404'],
  'nale-logistics-and-expedite': ['ZZ40404'],
  'next-day-express': ['ZZ40404'],
  'on-time-messenger-service': ['ZZ40404'],
  'penn-star-transport': ['ZZ40404'],
  'power-house-courier': ['ZZ40404'],
  'prestige-delivery-service': ['ZZ40404'],
  'prestige-expeditors': ['ZZ40404'],
  'primetime-delivery-and-warehouse': ['ZZ40404'],
  'priority-dispatch': ['ZZ40404'],
  'gold-cross-courier': ['ZZ40404'],
  'reliable-delivery': ['ZZ40404'],
  'river-city-rush': ['ZZ40404'],
  'route-messengers-of-pennsylvania': ['ZZ40404'],
  'rush-247-courier': ['ZZ40404'],
  'supreme-systems': ['ZZ40404'],
  'transporters-logistics': ['ZZ40404'],
  'velox-express': ['ZZ40404'],
  waltco: ['ZZ40404'],
  'washington-express': ['ZZ40404'],
  'ran-express': ['000000000306'],
  'exigent-express': ['000000000405'],
  'class-package': ['000000000504'],
  avfast: ['000000000700'],
  transcruzado: ['000000000701'],
  transagueda: ['000000000702'],
  ship2u: ['000000000703'],
  'leiri-logistica': ['000000000704'],
  mudacarga: ['000000000705'],
  logbox: ['000000000706'],
  '2660-express': ['000000000707'],
  transam: ['000000000708'],
  'rlr-express': ['000000000709'],
  'ta-transportes': ['000000000710'],
  gallytrans: ['000000000711'],
  'ancoras-e-margens': ['000000000712'],
  'episodio-volumoso': ['000000000713'],
  'estafetas-ao-minuto': ['000000000714'],
  trivialscore: ['000000000715'],
  gigantexpress: ['000000000716'],
  'sentido-do-tempo': ['000000000717'],
  'trilhos-dinamicos': ['000000000718'],
  'fly-time': ['000000000719'],
  'acr-transportes': ['000000000720'],
  ttmb: ['000000000721'],
  'cristao-shipping': ['ZZ0000000101'],
  'raf-ph': ['ZZ0000000102'],
  lymans: ['ZZLYMANS0101'],
  aiya: ['AY0000000001'],
  knl: ['KNL0000000001'],
  yuex: ['YX0000000001'],
  'make-fly': ['MKF0000000001'],
  gox: ['GOX0000000001'],
  'hst-express': ['HST0000000001'],
  ausdirect: ['AUD0000000001'],
  'huawei-yinxiang': ['HWYX0000000001'],
  jiahao: ['JH0000000001'],
  'octopus-logistics': ['BZY0000000001'],
  'ecg-express': ['ECG0000000001'],
  jiehang: ['JH0000000001'],
  ecgo: ['ECGO000000001'],
  'ema-logistics': ['EMA0000000001'],
  fanglian: ['FL0000000001'],
  'hongxing-express': ['HX0000000001'],
  'e-fun-logistics': ['YF0000000001'],
  hanbang: ['HBGYL0000000001'],
  yuanzk: ['YZK0000000001'],
  chuanshanjia: ['CSJ0000000001'],
  'cce-express': ['CCE0000000001'],
  'kurer-as': ['880352914'],
  'a3-transport': ['731846205'],
  'alfta-frakt': ['642097318'],
  'apollo-budbiler': ['557213946'],
  'bergen-transport-sentral': ['468530172'],
  'bla-kurer': ['379624851'],
  'em-distribusjon': ['195863427'],
  'hadeland-bud': ['731406285'],
  'hurtig-gutta': ['742518396'],
  'hss-transport': ['753629417'],
  itide: ['764730528'],
  'loadmaster-no': ['775841639'],
  'quick-transport': ['786952741'],
  smafrakt: ['797063852'],
  'svenns-transport': ['618174963'],
  'tromso-budbil-sentral': ['629285174'],
  trobud: ['710264358'],
  varubud: ['720583146'],
  'eek-logistikk': ['730918425'],
  lillebil: ['750847231'],
  meyership: ['760129584'],
  sandahls: ['770654812'],
  'sped-trans': ['780295163'],
  'a2b-fi': ['815230476'],
  enset: ['826341587'],
  blackhaul: ['ZZZ0000001'],
  'on-the-dot': ['ZZZZZZZZZ'],
  'aranova-couriers': ['ZZZZZZZZZ'],
  'rgr-courier': ['ZZZZZZZZZ'],
  'flash-parcels': ['ZZZZZZZZZ'],
  'klm-express': ['ZZZZZZZZZ'],
  'delicate-courier': ['ZZZZZZZZZ'],
  'urgentgo-courier': ['ZZZZZZZZZ'],
  'wpe-freight-services': ['ZZZ0000001'],
  'local-freight': ['ZZZ0000001'],
  'fftm': ['ZZZ0000001'],
  'se-national-transport': ['ZZZ0000001'],
  'casella-express': ['ZZZ0000001'],
  'code-transport': ['ZZZ0000001'],
  'multi-transport-logistics': ['ZZZ0000001'],
  'doble-express-transport': ['ZZZ0000001'],
  'primetime-express': ['ZZ00000001'],
  'jkj-express': ['ZZ00000001'],
  'aptekor-couriers': ['ZZ40404'],
  'chf-global-logistics': ['ZZ40404'],
  'cloud-logistics-za': ['ZZ40404'],
  'courier-solutions-za': ['ZZ40404'],
  'cwiq-cargo': ['ZZ40404'],
  'dt-solutions': ['ZZ40404'],
  'el-express': ['ZZ40404'],
  'epx-courier': ['ZZ40404'],
  'first-light-couriers': ['ZZ40404'],
  'freight-innovations': ['ZZ40404'],
  'go-girl-couriers': ['ZZ40404'],
  'ict-south-africa': ['ZZ40404'],
  'logistics-365': ['ZZ40404'],
  'reymar-freight': ['ZZ40404'],
  'rhenus-za': ['ZZ40404'],
  'seca-international': ['ZZ40404'],
  'sem-moving': ['ZZ40404'],
  'shalom-express': ['ZZ40404'],
  'swe-za': ['ZZ40404'],
  'union-freight-services': ['ZZ40404'],
  'option-couriers': ['ZZ00000001'],
  'skynet-in': ['SKY000000001'],
  'lufthansa-cargo': ['020-00000000'],
  'korean-air-cargo': ['180-00000000'],
  'iag-cargo': ['125-00000000'],
  'greenway-vn': ['G0000000000000001'],
  'the-human-express': ['THE0000000000000001'],
  'ubx-uk': ['UBX0000000001'],
  'world-package': ['WPL0000000001'],
  'hart2hart-express': ['800000001'],
  'flight-logistics': ['FLG0000000001'],
  'ecourier-uk': ['10000001'],
  'abacus-express-logistics': ['AEL0000000001'],
  'ce-couriers': ['CEC0000000001'],
  'despatch-point': ['DPT0000000001'],
  'bnm-logistics': ['BNM0000000001'],
  'eastwest-cargo': ['EWC0000000001'],
  'gateway-international-uk': ['GWI0000000001'],
  'hr-air': ['HRA0000000001'],
  'lca-international': ['LCA0000000001'],
  'think-worldwide': ['TWW0000000001'],
  'mark-3-international': ['MKT0000000001'],
  'minster-worldwide': ['MWW0000000001'],
  'mission-express': ['MEX0000000001'],
  'one-stop-logistics': ['OSL0000000001'],
  'onflight-couriers': ['ONF0000000001'],
  'quickshift-uk': ['QSU0000000001'],
  'rst-direct': ['RST0000000001'],
  'superior-logistics': ['SUP0000000001'],
  'team-global-uk': ['TGU0000000001'],
  'time-definite-logistics': ['TDL0000000001'],
  velta: ['VLT0000000001'],
  'rapid-despatch': ['RDL0000000001'],
  'nationwide-courier-service': ['NCS0000000001'],
  'impact-express-uk': ['IMX0000000001'],
  'perform-worldwide': ['PWW0000000001'],
  'icr-worldwide': ['ICR0000000001'],
  'associated-air-services': ['AAS0000000001'],
  'pearl-couriers': ['PRL0000000001'],
  'axis-global-freight': ['AGF0000000001'],
  expressair: ['EXA0000000001'],
  'team-air-express': ['TAE0000000001'],
  'miracle-international': ['MIR0000000001'],
  'logix-couriers': ['LGX0000000001'],
  'deadline-couriers': ['DLC0000000001'],
  'surespeed-couriers': ['SSC0000000001'],
  'ict-gb': ['ICT0000000001'],
  'dx-partners': ['DXP0000000001'],
  zedcarz: ['ZED0000000001'],
  'inter-company-despatch': ['ICD0000000001'],
  'airwings-india': ['AW0000000001'],
  'eps-cross-border': ['EPSCRO99000025'],
  'hong-hai-chain': ['HONGHA99000025'],
  skuare: ['SKUARE99000025'],
  yatatong: ['YATATO99000025'],
  jiazhi: ['JIAZHI99000025'],
  haoyu: ['HAOYU99000025'],
  'ada-international': ['ADAI9900000025'],
  meiyi: ['MEIYI9900000025'],
  shenglitong: ['TEST0000000001'],
  zonace: ['TEST0000000001'],
  zhichu: ['ZHICHU9900000025'],
  'fengchi-jiyun': ['FCJY9900000025'],
  fulai: ['FULAI99000025'],
  'haixin-express': ['HXYT9900000025'],
  maohong: ['MHGJ9900000025'],
  '218wl': ['TEST0000000001'],
  yahua: ['TEST0000000001'],
  'kco-logistics': ['TEST0000000001'],
  gorto: ['TEST0000000001'],
  hosto: ['TEST0000000001'],
  'jy-express': ['TEST0000000001'],
  lanjing: ['TEST0000000001'],
  ppex: ['TEST0000000001'],
  saiyascm: ['TEST0000000001'],
  xxz365: ['TEST0000000001'],
  senyu: ['TEST0000000001'],
  wanmeng: ['TEST0000000001'],
  yqs: ['TEST0000000001'],
  jialin56: ['TEST0000000001'],
  lianyeint: ['TEST0000000001'],
  auhawk: ['TEST0000000001'],
  '1j1log': ['TEST0000000001'],
  anyangda: ['TEST0000000001'],
  baisiyu: ['TEST0000000001'],
  'fanou-lianyun': ['TEST0000000001'],
  feitu: ['TEST0000000001'],
  'haohui-logistics': ['TEST0000000001'],
  'hongchen-lianyun': ['TEST0000000001'],
  heiliu: ['TEST0000000001'],
  'hexing-international': ['TEST0000000001'],
  youlaiyouwang: ['TEST0000000001'],
  huanqiudi: ['TEST0000000001'],
  jingchenen: ['TEST0000000001'],
  'jiede-scm': ['TEST0000000001'],
  'jimi-cross-border': ['TEST0000000001'],
  'jiyuan-scm': ['TEST0000000001'],
  'baijing-logistics': ['TEST0000000001'],
  'letong-cross-border': ['TEST0000000001'],
  'meijia-cross-border': ['TEST0000000001'],
  onewhale: ['TEST0000000001'],
  'ouchi-scm': ['TEST0000000001'],
  'qianhai-gongxiang': ['TEST0000000001'],
  shandianmao: ['TEST0000000001'],
  shunsu: ['TEST0000000001'],
  saijing: ['TEST0000000001'],
  baishun: ['TEST0000000001'],
  'changfu-freight': ['TEST0000000001'],
  kunyuan: ['TEST0000000001'],
  'ouke-cross-border': ['TEST0000000001'],
  'shengda-cross-border': ['TEST0000000001'],
  xuanfeng: ['TEST0000000001'],
  tenghui: ['TEST0000000001'],
  'yingtai-cross-border': ['TEST0000000001'],
  'xinghuo-scm': ['TEST0000000001'],
  xinguofeng: ['TEST0000000001'],
  'ges-dongfang-huanqiu': ['TEST0000000001'],
  'yiwu-jieda': ['TEST0000000001'],
  yinuoda: ['TEST0000000001'],
  yongshengda: ['TEST0000000001'],
  'yuanteng-yuntong': ['TEST0000000001'],
  yuntuo: ['TEST0000000001'],
  'yunyi-scm': ['TEST0000000001'],
  'zhiye-scm': ['TEST0000000001'],
  'zhongnan-tongda': ['TEST0000000001'],
  'qifly-logistics': ['TEST0000000001'],
  'hongjie-logistics': ['TEST0000000001'],
  'qihang-cross-border': ['TEST0000000001'],
  'yitong-logistics': ['TEST0000000001'],
  'cbs-express': ['TEST0000000001'],
  'kya-kenya-shipping': ['TEST0000000001'],
  'shenzhen-xinsu': ['TEST0000000001'],
  'aohai-international': ['TEST0000000001'],
  'licheng-international': ['TEST0000000001'],
  'kuaduobang': ['TEST0000000001'],
  'yiheng-international': ['TEST0000000001'],
  'lantuotianxia': ['TEST0000000001'],
  'menghui-freight': ['TEST0000000001'],
  'ferryboat-logistics': ['TEST0000000001'],
  'chengfeng-freight': ['TEST0000000001'],
  'dahuangfeng': ['TEST0000000001'],
  'dw-cargo': ['TEST0000000001'],
  'guanyu-global': ['TEST0000000001'],
  'youyisu': ['TEST0000000001'],
  'hanghui-logistics': ['TEST0000000001'],
  'hengjieshi': ['TEST0000000001'],
  'jiashun-hengtong': ['TEST0000000001'],
  'jieshun-lianyun': ['TEST0000000001'],
  'jiashite': ['TEST0000000001'],
  'kaisu-international': ['TEST0000000001'],
  'kuayida': ['TEST0000000001'],
  'leyi-international': ['TEST0000000001'],
  'lianhangda': ['TEST0000000001'],
  'lkl-express': ['TEST0000000001'],
  'lianshuncheng': ['TEST0000000001'],
  'land-logistics': ['TEST0000000001'],
  'rishenghui': ['TEST0000000001'],
  'rixinda': ['TEST0000000001'],
  'shunheng-supply-chain': ['TEST0000000001'],
  'siji-international': ['TEST0000000001'],
  'suketong': ['TEST0000000001'],
  'yixunda': ['TEST0000000001'],
  'wanguo-youlian': ['TEST0000000001'],
  'yuxiantong': ['TEST0000000001'],
  'xinhang-supply-chain': ['TEST0000000001'],
  'xingruitong': ['TEST0000000001'],
  'zhongya-tongda': ['TEST0000000001'],
  'expvia': ['TEST0000000001'],
  'dida-international': ['TEST0000000001'],
  'tongtu-international': ['TEST0000000001'],
  'oujing-yuncang': ['TEST0000000001'],
  'aun-express': ['TEST0000000001'],
  'huaguo-cross-border': ['TEST0000000001'],
  'lulu-yuntong': ['TEST0000000001'],
  'yunhangtong': ['TEST0000000001'],
  'chuangzhan': ['TEST0000000001'],
  'yuanfeixing': ['TEST0000000001'],
  'yinrui-freight': ['TEST0000000001'],
  'yundatong-truck': ['TEST0000000001'],
  'bohang-international': ['TEST0000000001'],
  'kuayunbang': ['TEST0000000001'],
  'yuze-international': ['TEST0000000001'],
  'hongsheng-supply-chain': ['TEST0000000001'],
  'sanhe-yuntong': ['TEST0000000001'],
  'fengxing-freight': ['TEST0000000001'],
  'jintaida-group': ['TEST0000000001'],
  '615-scm': ['TEST0000000001'],
  'kuqi': ['TEST0000000001'],
  'anjieyun': ['TEST0000000001'],
  'anyida': ['TEST0000000001'],
  'mingchuan-international': ['TEST0000000001'],
  'teng-hong': ['TEST0000000001'],
  'xinyong-international': ['TEST0000000001'],
  'jiyun-qixing': ['TEST0000000001'],
  'jinxinda-international': ['TEST0000000001'],
  'bojue-cargo': ['TEST0000000001'],
  'xunjing-international': ['TEST0000000001'],
  'yongcheng-international': ['TEST0000000001'],
  'kaiyi-international': ['TEST0000000001'],
  'xingyi-international': ['TEST0000000001'],
  'sijitong-international': ['TEST0000000001'],
  'jinlan-global': ['TEST0000000001'],
  'dashuai-lianyun': ['TEST0000000001'],
  'anzhijie': ['TEST0000000001'],
  'baijiade': ['TEST0000000001'],
  'baihang-international': ['TEST0000000001'],
  'changda-cross-border': ['TEST0000000001'],
  'changyi-logistics': ['TEST0000000001'],
  'dongang-international': ['TEST0000000001'],
  'dongfei-international': ['TEST0000000001'],
  'donghao-shenzhen': ['TEST0000000001'],
  'dixin-international': ['TEST0000000001'],
  'duxiu-kaixin': ['TEST0000000001'],
  'daoyi-international': ['TEST0000000001'],
  'fasite-supply-chain': ['TEST0000000001'],
  'oumeijia': ['TEST0000000001'],
  'feifan-cross-border': ['TEST0000000001'],
  'feixiang-henan': ['TEST0000000001'],
  'feiyue-global': ['TEST0000000001'],
  'fuyuantong': ['TEST0000000001'],
  'shihua-freight': ['TEST0000000001'],
  'liangu-supply-chain': ['TEST0000000001'],
  'haohang-yuntong': ['TEST0000000001'],
  'hongbang-cross-border': ['TEST0000000001'],
  'haichengda': ['TEST0000000001'],
  'huafeng-xintai': ['TEST0000000001'],
  'hhm-express': ['TEST0000000001'],
  'honza-logistics': ['TEST0000000001'],
  'huipaida': ['TEST0000000001'],
  'hengtong-supply-chain': ['TEST0000000001'],
  'huanxing-suda': ['TEST0000000001'],
  'hengyi-international': ['TEST0000000001'],
  'jiegao-yuntong': ['TEST0000000001'],
  'jinhai-freight': ['TEST0000000001'],
  'jiahe-freight': ['TEST0000000001'],
  'jinhong-shipping': ['TEST0000000001'],
  'jinshida': ['TEST0000000001'],
  'jieshunrong': ['TEST0000000001'],
  'jingzhou-huiyuan': ['TEST0000000001'],
  'kuaikeli': ['TEST0000000001'],
  'kuaixin-jieyun': ['TEST0000000001'],
  'leanda': ['TEST0000000001'],
  'longmo-supply-chain': ['TEST0000000001'],
  'litian-freight': ['TEST0000000001'],
  'lulong-international': ['TEST0000000001'],
  'lingqihang': ['TEST0000000001'],
  'longxinda': ['TEST0000000001'],
  'pengchengda': ['TEST0000000001'],
  'pengyi-cross-border': ['TEST0000000001'],
  'qide-supply-chain': ['TEST0000000001'],
  'sulianda': ['TEST0000000001'],
  'rongjiada': ['TEST0000000001'],
  'chaoda-shanghai': ['TEST0000000001'],
  'santong-yida': ['TEST0000000001'],
  'haohai-freight': ['TEST0000000001'],
  'hengshengtong': ['TEST0000000001'],
  'linchengda': ['TEST0000000001'],
  'longyun-sutong': ['TEST0000000001'],
  'tianhao-freight': ['TEST0000000001'],
  'tongwangda': ['TEST0000000001'],
  'wanshang-supply-chain': ['TEST0000000001'],
  'xuanlongxiang': ['TEST0000000001'],
  'yuean-international': ['TEST0000000001'],
  'yichen-freight': ['TEST0000000001'],
  'yimai-supply-chain': ['TEST0000000001'],
  'yingsutong': ['TEST0000000001'],
  'youxianda': ['TEST0000000001'],
  'zhaochi-supply-chain': ['TEST0000000001'],
  'zhonghang-jieyun': ['TEST0000000001'],
  'donghao-zhejiang': ['TEST0000000001'],
  'zhongnanxing': ['TEST0000000001'],
  'anu-express': ['TEST0000000001'],
  'bigexpress-au': ['TEST0000000001'],
  'ciciair': ['TEST0000000001'],
  'feida-express': ['TEST0000000001'],
  'itao-express': ['TEST0000000001'],
  'nzt-logistics': ['TEST0000000001'],
  'xfly-express': ['TEST0000000001'],
  'yifanus': ['TEST0000000001'],
  'zhongda-express': ['TEST0000000001'],
  'singexpress': ['TEST0000000001'],
  'yunfei-express': ['TEST0000000001'],
  'jdiex': ['TEST0000000001'],
  'jiachen-express': ['TEST0000000001'],
  'vanj-express': ['TEST0000000001'],
  'slkd': ['TEST0000000001'],
  'xlty56': ['TEST0000000001'],
  'hye': ['TEST0000000001'],
  'lucky-sky': ['TEST0000000001'],
  'jr-international': ['TEST0000000001'],
  'europai': ['TEST0000000001'],
  'feilixun-supply-chain': ['TEST0000000001'],
  'devtrans': ['TEST0000000001'],
  'nanpeng-international': ['TEST0000000001'],
  'ouhua-supply-chain': ['TEST0000000001'],
  'yitong-anda': ['TEST0000000001'],
  'dpx-express': ['TEST0000000001'],
  'tian-yun': ['TEST0000000001'],
  'jet-pass': ['TEST0000000001'],
  'servicarga-doral': ['TEST0000000001'],
  youyiex: ['TEST0000000001'],
  tclogx: ['TEST0000000001'],
  qyzw: ['TEST0000000001'],
  shexp: ['TEST0000000001'],
  ysf: ['TEST0000000001'],
  szkj: ['TEST0000000001'],
  'wf-express': ['TEST0000000001'],
  szcyex: ['TEST0000000001'],
  qsexp: ['TEST0000000001'],
  'zhongxianlian': ['TEST0000000001'],
  'zhongyida': ['TEST0000000001'],
  'ruida-zhengzhou': ['TEST0000000001'],
  'chenyu-freight': ['TEST0000000001'],
  'youdao-supply-chain': ['TEST0000000001'],
  'fulinmen-logistics': ['TEST0000000001'],
  'shina-international': ['TEST0000000001'],
  'wusuda-international': ['TEST0000000001'],
  'huanya-baishi': ['TEST0000000001'],
  'yufeng-supply-chain': ['TEST0000000001'],
  'junsun-freight': ['TEST0000000001'],
  'yamasun-supply-chain': ['TEST0000000001'],
  'boyue-international': ['TEST0000000001'],
  'xinchengjieda': ['TEST0000000001'],
  'fullshine-freight': ['TEST0000000001'],
  'fowode-international': ['TEST0000000001'],
  'fuyingda-supply-chain': ['TEST0000000001'],
  'fengyunda-freight': ['TEST0000000001'],
  'qicheng-international': ['TEST0000000001'],
  'huida-international': ['TEST0000000001'],
  'hongyi-supply-chain': ['TEST0000000001'],
  'jinhang-international': ['TEST0000000001'],
  'jinghang-supply-chain': ['TEST0000000001'],
  'jisuhang-supply-chain': ['TEST0000000001'],
  'junwei-freight': ['TEST0000000001'],
  'jingxiangda': ['TEST0000000001'],
  'juxin-international': ['TEST0000000001'],
  'lingfan-international': ['TEST0000000001'],
  'longzhengda': ['TEST0000000001'],
  'mohe-freight': ['TEST0000000001'],
  'qianfan-international': ['TEST0000000001'],
  'qinjieyou': ['TEST0000000001'],
  'ruisheng-express': ['TEST0000000001'],
  'ruishengtong': ['TEST0000000001'],
  'shenzhen-shenghang': ['TEST0000000001'],
  'swiftj': ['TEST0000000001'],
  'huizetong': ['TEST0000000001'],
  'kunda-international': ['TEST0000000001'],
  'mida-freight': ['TEST0000000001'],
  'yuxuanhang': ['TEST0000000001'],
  'xinhongtu': ['TEST0000000001'],
  'xushengchen': ['TEST0000000001'],
  'xizhiwang': ['TEST0000000001'],
  'yixuan-international': ['TEST0000000001'],
  'yijing-supply-chain': ['TEST0000000001'],
  'youkun-logistics': ['TEST0000000001'],
  'yosenda': ['TEST0000000001'],
  'yuanji-logistics': ['TEST0000000001'],
  'yushunda': ['TEST0000000001'],
  'huarui-freight': ['TEST0000000001'],
  'anchi-freight': ['TEST0000000001'],
  'minghang-international': ['TEST0000000001'],
  'handspost': ['TEST0000000001'],
  'huifanghua': ['TEST0000000001'],
  'hangmei-yuntong': ['TEST0000000001'],
  'juhongxin': ['TEST0000000001'],
  'jialin-yuntong': ['TEST0000000001'],
  'letianpai': ['TEST0000000001'],
  'meiyu-international': ['TEST0000000001'],
  'tuosheng-international': ['TEST0000000001'],
  'wodatong': ['TEST0000000001'],
  'wanyunda': ['TEST0000000001'],
  'xingshen-cross-border': ['TEST0000000001'],
  'yipaida': ['TEST0000000001'],
  'zhongying-freight': ['TEST0000000001'],
  'zhuoyue-gaopin': ['TEST0000000001'],
  'chenfeiyang': ['TEST0000000001'],
  'zhongle-freight': ['TEST0000000001'],
  'bocheng-cross-border': ['TEST0000000001'],
  'shenzhen-yitong': ['TEST0000000001'],
  'damuzhi': ['TEST0000000001'],
  'hengxin-freight': ['TEST0000000001'],
  'tuobao-freight': ['TEST0000000001'],
  'jiayun-hongtong': ['TEST0000000001'],
  'tongyang-dahai': ['TEST0000000001'],
  'weiyida': ['TEST0000000001'],
  'yuehangtong': ['TEST0000000001'],
  'zhongtuanyun': ['TEST0000000001'],
  'baicheng-international': ['TEST0000000001'],
  'deshao-international': ['TEST0000000001'],
  'jiaduobao': ['TEST0000000001'],
  'chuanqi-international': ['TEST0000000001'],
  'yingmei-cross-border': ['TEST0000000001'],
  'zhongfeiyang': ['TEST0000000001'],
  'zhongmao-supply-chain': ['TEST0000000001'],
  'chaozhan-international': ['TEST0000000001'],
  'zhuer-international': ['TEST0000000001'],
  'hengjiaxin-freight': ['TEST0000000001'],
  'vau-express': ['TEST0000000001'],
  'lsz-logistics': ['TEST0000000001'],
  'diyi-supply-chain': ['TEST0000000001'],
  'fangtuo-international': ['TEST0000000001'],
  'hongshi-international': ['TEST0000000001'],
  'kunsheng-supply-chain': ['TEST0000000001'],
  'yixin-international': ['TEST0000000001'],
  'baoshuntong': ['TEST0000000001'],
  'lixiang-international': ['TEST0000000001'],
  'zhuoyou-cross-border': ['TEST0000000001'],
  'meixuntong': ['TEST0000000001'],
  'pengzhanshun': ['TEST0000000001'],
  'gude-supply-chain': ['TEST0000000001'],
  'honor-logistics': ['TEST0000000001'],
  'bondex': ['TEST0000000001'],
  'chenda-supply-chain': ['TEST0000000001'],
  'chaoju-international': ['TEST0000000001'],
  'jingyao-logistics': ['TEST0000000001'],
  'jingchuan-international': ['TEST0000000001'],
  'luchengjunda': ['TEST0000000001'],
  'lixing-international': ['TEST0000000001'],
  'wanxiang-international': ['TEST0000000001'],
  'tengyou-international': ['TEST0000000001'],
  'xianyu-freight': ['TEST0000000001'],
  'yinglong-international': ['TEST0000000001'],
  'zhongao-supply-chain': ['TEST0000000001'],
  'zhonghui-international': ['TEST0000000001'],
  'zhongsen-international': ['TEST0000000001'],
  'shengjie-tongda': ['TEST0000000001'],
  'shengtong-jieyun': ['TEST0000000001'],
  'chuangrongda': ['TEST0000000001'],
  'top-post': ['TEST0000000001'],
  'zhuoxun-cross-border': ['TEST0000000001'],
  'yuyang-international': ['TEST0000000001'],
  'jitu-freight': ['TEST0000000001'],
  'huajing-freight': ['TEST0000000001'],
  'xieshida': ['TEST0000000001'],
  'xinyongheng': ['TEST0000000001'],
  'huayang-rongsheng': ['TEST0000000001'],
  'hengchuang-gonghang': ['TEST0000000001'],
  'hengpai-international': ['TEST0000000001'],
  'jifeng-international': ['TEST0000000001'],
  'jienuoda': ['TEST0000000001'],
  'meichang-international': ['TEST0000000001'],
  'qingyuan-international': ['TEST0000000001'],
  'shengchang-tongda': ['TEST0000000001'],
  'telai-freight': ['TEST0000000001'],
  'hongji-international': ['TEST0000000001'],
  'xingmu-international': ['TEST0000000001'],
  'xuxinda-international': ['TEST0000000001'],
  'yiwu-hongyu': ['TEST0000000001'],
  'youji-international': ['TEST0000000001'],
  'yaoyuan-supply-chain': ['TEST0000000001'],
  'baisheng-international': ['TEST0000000001'],
  'qiruida-international': ['TEST0000000001'],
  'shangpin-sutong': ['TEST0000000001'],
  'sumtom': ['ZQ9900000017'],
  'aoxun-international': ['TEST0000000001'],
  'linda-supply-chain': ['TEST0000000001'],
  'yifangda-freight': ['TEST0000000001'],
  'yueyang-supply-chain': ['TEST0000000001'],
  'hongxin-cross-border': ['TEST0000000001'],
  'skyjet-logistics': ['SKYJ9900000025'],
  'yunyi-express': ['YYGJ9900000025'],
  'shyexpress': ['TEST0000000001'],
  'bluebull': ['TEST0000000001'],
  'udel': ['TEST0000000001'],
  'feihu-logistics': ['TEST0000000001'],
  'changxing-freight': ['TEST0000000001'],
  'tianjing-supply-chain': ['TEST0000000001'],
  'huahongyu-supply-chain': ['TEST0000000001'],
  'ronme-logistics': ['TEST0000000001'],
  'xinli-freight': ['TEST0000000001'],
  dongzhilin: ['TEST0000000001'],
  'renan-logistics': ['TEST0000000001'],
  'haoxiang-international': ['TEST0000000001'],
  'suda-international': ['TEST0000000001'],
  jisuyunda: ['TEST0000000001'],
  'junce-freight': ['TEST0000000001'],
  'suhui-international': ['TEST0000000001'],
  'xihongshi-international': ['TEST0000000001'],
  'shencheng-freight': ['TEST0000000001'],
  'zhuojie-international': ['TEST0000000001'],
  'unovy-supply-chain': ['TEST0000000001'],
  'yufeida-logistics': ['TEST0000000001'],
  'zhengqing-logistics': ['TEST0000000001'],
  zoosam: ['TEST0000000001'],
  'yihua-logistics': ['TEST0000000001'],
  'zhitong-supply-chain': ['TEST0000000001'],
  'tianlida-international': ['TEST0000000001'],
  'zhongqi-international': ['TEST0000000001'],
  'rico-cargo': ['TEST0000000001'],
  'jiachi-yuntong': ['TEST0000000001'],
  'wanke-freight': ['TEST0000000001'],
  'yueda-international': ['TEST0000000001'],
  'zetian-international': ['TEST0000000001'],
  'dadi-logistics': ['TEST0000000001'],
  'yida-international': ['TEST0000000001'],
  'hongshida-freight': ['TEST0000000001'],
  'huahangda-international': ['TEST0000000001'],
  'huawen-international': ['TEST0000000001'],
  'wanguo-yuntong': ['TEST0000000001'],
  'lekuai-logistics': ['TEST0000000001'],
  'quanchi-international': ['TEST0000000001'],
  'haichuan-supply-chain': ['TEST0000000001'],
  'zhanfei-international': ['TEST0000000001'],
  'zhongyi-supply-chain': ['TEST0000000001'],
  'waihang-international': ['TEST0000000001'],
  'wanhe-yuntong': ['TEST0000000001'],
  'xingyu-international': ['TEST0000000001'],
  'yier-international': ['TEST0000000001'],
  'youmao-logistics': ['TEST0000000001'],
  'bandrui-international': ['TEST0000000001'],
  'datang-jieyun': ['TEST0000000001'],
  'dongxin-yuntong': ['TEST0000000001'],
  'ekuaiyun-supply-chain': ['TEST0000000001'],
  'hengsuda-international': ['TEST0000000001'],
  parcelfly: ['TEST0000000001'],
  'yifei-yida': ['TEST0000000001'],
  ougu: ['TEST0000000001'],
  'zhixuan-yuncang': ['TEST0000000001'],
  zhiteng: ['TEST0000000001'],
  'wynn-express': ['WYNNEX99000025'],
  'a-1-delivery': ['DSTEST0101'],
  'airport-courier-service': ['DSTEST0102'],
  'atl-courier': ['DSTEST0103'],
  'charlie-courier': ['DSTEST0104'],
  'the-courier-company': ['DSTEST0105'],
  'courrier-slr': ['DSTEST0106'],
  'dc-courrier': ['DSTEST0107'],
  'de-sousa-logistics': ['DSTEST0108'],
  'expedite-delivery-system': ['DSTEST0109'],
  'intermountain-express': ['DSTEST0110'],
  mailpak: ['DSTEST0111'],
  'meadowlark-logistics': ['DSTEST0112'],
  'urgence-courrier-colis-cargo': ['DSTEST0113'],
  novaxpress: ['DSTEST0114'],
  pacex: ['DSTEST0115'],
  'package-express': ['DSTEST0116'],
  'personal-touch-courier': ['DSTEST0117'],
  'pronto-delivery': ['DSTEST0118'],
  'rs-express': ['DSTEST0119'],
  'pace-usa': ['DSTEST0120'],
  'american-expediting': ['DSTEST0121'],
  'adl-delivery': ['DSTEST0122'],
  biotrans: ['DSTEST0123'],
  'f-and-g-truck-and-crane': ['DSTEST0124'],
  'transport-levasse': ['DSTEST0125'],
  'data-rush': ['DSTEST0126'],
  'quick-messenger-service': ['DSTEST0127'],
  'local-transports': ['DSTEST0128'],
  'reinke-courier-services': ['DSTEST0129'],
  'caduceus-medical-logistics': ['DSTEST0130'],
  't-and-t-logistics': ['DSTEST0131'],
  'huanyi-international': ['TEST0000000001'],
  tocinda: ['TEST0000000001'],
};

function credential(validator: string, number: string, carrier: string): string {
  switch (validator) {
    case 'swissPostcode': case 'swissOrFrancePostcode': case 'internationalPostcode': return '8000';
    case 'francePostcode': case 'colisPrivePostcode': return '75001';
    case 'germanyPostcode': return '00000';
    case 'paackPostcode': return '28001';
    // Made-up digits: the test never reaches a site.
    case 'phoneLastFour': return '0000';
    case 'planzerSharedUrl':
      return `https://trackandtrace.planzergroup.com/shared/sendungen/${number}?accessKey=${'A'.repeat(32)}`;
    case 'dachserCapabilityUrl':
      return `https://customeriberia.dachser.com/customerarea/utilidades/seguimiento-publico/detalle?numeroUnico=${number}&hash=AAAAAAAA`;
    case 'instaboxCapabilityUrl':
      return `https://track.instabox.com/sv/${number}?authCode=${'A'.repeat(32)}`;
    case 'truskCapabilityUrl':
      return `https://track.trusk.com/${number}`;
    case 'freightwaysCapabilityUrl': {
      const receiver = carrierLinkRules(carrier as CarrierId).find((rule) => rule.keepsCapabilityUrl)!.domains[0];
      return `https://${receiver}/?consignmentid=CU..${number}.Z.0000000.1`;
    }
    case 'amazonShareUrl':
      return `https://www.amazon.co.uk/progress-tracker/package/share/?shareToken=${amazonShareToken(number)}`;
    case 'mendrixCapabilityUrl': {
      const host = carrierLinkRules(carrier as CarrierId).find((rule) => rule.keepsCapabilityUrl)!.domains[0];
      return `https://${host}/TrackAndTrace/tnt?Tracecode=${number}&OrderId=1`;
    }
    default: throw new Error(`No synthetic credential for ${validator}`);
  }
}

/** A carrier's corpus numbers, with synthetic credentials where the catalog asks for one. */
function carrierInputs(carrier: string): TrackingInput[] {
  const numbers = (corpus.get(carrier) ?? []).filter((record) => !['negative', 'quarantined'].includes(record.role)).map((record) => record.number);
  return (numbers.length ? numbers : UNSAMPLED[carrier] ?? []).map((raw) => {
    // The number as the carrier knows it, which its adapter is given: a Tiui folio, a JRS Express, an IQ Fulfillment or a ZMC Express reference or a Pošta bez hranic number with its hyphens.
    const number = carrierTrackingNumber(raw, carrier);
    const input: TrackingInput = { number };
    for (const requirement of activeRequirements(carrier, number)) {
      const value = credential(requirement.validator, number, carrier);
      if (requirement.field === 'trackingUrl') input.trackingUrl = value;
      else if (requirement.field === 'phoneDigits') input.phoneDigits = value;
      else input.postcode = value;
    }
    return input;
  });
}

interface Subject { factory: AdapterFactory; inputs: () => TrackingInput[] }

/** Each adapter with the numbers of the carriers it serves; each provider with postal and courier numbers. */
const SUBJECTS: Readonly<Record<string, Subject>> = {
  Track718: { factory: track718, inputs: () => carrierInputs('juxi-express') },
  ...Object.fromEntries(Object.entries(REGISTRY.factories).map(([id, factory]) => [id, { factory, inputs: () =>
    [...new Set([id, ...Object.entries(REGISTRY.carriers).filter(([, adapter]) => adapter === id).map(([carrier]) => carrier)])]
      .flatMap(carrierInputs) }])),
  ...Object.fromEntries(Object.entries({ Ship24: ship24, ParcelsApp: parcelsApp, 'Postal Ninja': postalNinja, '17TRACK': seventeenTrack, UPU: upu })
    .map(([source, factory]) => [source, { factory, inputs: () => ['swiss-post', 'ups'].flatMap(carrierInputs).map(({ number }) => ({ number })) }])),
};

/** Between harnesses the global fetch refuses, so a lookup that outlives its test reaches no carrier. */
const refuse: typeof fetch = () => Promise.reject(new Error('The conformance test sends no request'));
vi.stubGlobal('fetch', refuse);

function environment(fetcher: typeof fetch, browsers: Browsers, recorder: StepRecorder = NOOP_RECORDER): AdapterEnvironment {
  return {
    fetcher, userAgent: HOST_USER_AGENT, recorder, env: {},
    trawl: browsers.service ? new TrawlClient(BROWSER_SERVICE, fetcher) : null,
    browserExecutablePath: browsers.chromium ? '/synthetic/chromium' : null,
  };
}

/**
 * A transport that answers nothing and ends each request only when its signal
 * aborts. The local browser launches, then never opens a page.
 */
function harness(subject: string, browsers: Browsers) {
  const signals: AbortSignal[] = [];
  let requested!: () => void;
  const firstRequest = new Promise<void>((resolve) => { requested = resolve; });
  const stalled = () => new Promise<never>(() => {});
  const launch = vi.mocked(chromium.launch).mockReset().mockImplementation(async () => {
    requested();
    return { version: () => '1.0', newContext: stalled, newPage: stalled, close: async () => {} } as never;
  });
  const fetcher = vi.fn<typeof fetch>((input, init) => new Promise<Response>((_, reject) => {
    const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
    if (signal) {
      signals.push(signal);
      if (signal.aborted) reject(signal.reason);
      else signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    }
    requested();
  }));
  vi.stubGlobal('fetch', fetcher);
  return { adapter: SUBJECTS[subject]!.factory(environment(fetcher, browsers)), firstRequest,
    requests: () => fetcher.mock.calls.length + launch.mock.calls.length,
    /** The requests nothing has ended: those sent without a signal, or whose signal has not aborted. */
    running: () => fetcher.mock.calls.length - signals.filter((signal) => signal.aborted).length,
    /** The User-Agent of each request to a carrier, as fetch sends it: `init` headers replace a `Request`'s. */
    userAgents: () => fetcher.mock.calls
      .filter(([input]) => !(input instanceof Request ? input.url : String(input)).startsWith(BROWSER_SERVICE))
      .map(([input, init]) => (init?.headers !== undefined ? new Headers(init.headers)
        : input instanceof Request ? input.headers : new Headers()).get('user-agent')) };
}

/**
 * One adapter behind a registry, over a transport that refuses every request at
 * once, with the recorder a host gives both the adapter and the dispatch.
 */
function refused(subject: string, browsers: Browsers) {
  const recorder = { ...NOOP_RECORDER, lookup: vi.fn<StepRecorder['lookup']>() };
  vi.mocked(chromium.launch).mockReset().mockRejectedValue(new Error('The conformance test launches no browser'));
  vi.stubGlobal('fetch', refuse);
  return { recorder, registry: new AdapterRegistry({ factories: { [subject]: SUBJECTS[subject]!.factory }, carriers: { [subject]: subject } },
    environment(refuse, browsers, recorder)) };
}

type Operation = 'track' | 'recognize';
type Lookup = (adapter: CarrierAdapter, input: TrackingInput, context: TrackingContext) => Promise<unknown>;
const lookups: Record<Operation, Lookup> = {
  track: async (adapter, input, context) => adapter.track(input, context),
  recognize: async (adapter, input, context) => adapter.recognize!(input.number, context),
};

const settled = (pending: Promise<unknown>) => pending.then(() => 'answered' as const, () => 'failed' as const);
const within = (pending: Promise<unknown>, ms: number) => {
  let timer!: ReturnType<typeof setTimeout>;
  return Promise.race([settled(pending), new Promise<'pending'>((resolve) => { timer = setTimeout(() => resolve('pending'), ms); })])
    .finally(() => clearTimeout(timer));
};

/** Ends a lookup the test is done with and waits for it, so it calls no later harness. */
async function finish(controller: AbortController, pending: Promise<unknown>): Promise<void> {
  controller.abort(new Error('test finished'));
  await within(pending, SETTLE_MS);
}

/**
 * What a lookup is driven with: each distinct corpus number, and for tracking
 * the same number without its credential, since an adapter can take another
 * path for either.
 */
function samples(subject: string, operation: Operation): TrackingInput[] {
  const inputs = SUBJECTS[subject]!.inputs();
  const bare = inputs.map(({ number }) => ({ number: operation === 'recognize' ? (RECOGNIZED[subject] ?? String)(number) : number }));
  return [...new Map((operation === 'track' ? [...inputs, ...bare] : bare).map((input) => [JSON.stringify(input), input])).values()];
}

/** The samples whose lookup reaches the transport. The others answered or failed before any request. */
async function reaching(subject: string, browsers: Browsers, operation: Operation): Promise<TrackingInput[]> {
  const reached: TrackingInput[] = [];
  for (const input of samples(subject, operation)) {
    const { adapter, firstRequest } = harness(subject, browsers);
    const controller = new AbortController();
    const pending = lookups[operation](adapter, input, { signal: controller.signal });
    const outcome = await Promise.race([settled(pending), firstRequest.then(() => 'requested' as const)]);
    await finish(controller, pending);
    if (outcome === 'requested') reached.push(input);
  }
  return reached;
}

afterEach(() => { vi.stubGlobal('fetch', refuse); });
afterAll(() => { vi.unstubAllGlobals(); });

describe.each(Object.entries(ENVIRONMENTS))('%s', (_, browsers) => {
  describe.each(Object.keys(SUBJECTS))('%s honors the lookup context', (subject) => {
    const recognizes = SUBJECTS[subject]!.factory(environment(refuse, browsers)).recognize !== undefined;

    describe.each<Operation>(recognizes ? ['track', 'recognize'] : ['track'])('%s', (operation) => {
      const lookup = lookups[operation];
      // Recognition is plain HTTP by contract, so only tracking can be left without its browser.
      const browserless = operation === 'track' && BROWSER_ONLY[subject]?.every((browser) => !browsers[browser]) === true;
      let found: Promise<TrackingInput[]> | undefined;
      const reached = () => (found ??= reaching(subject, browsers, operation));

      if (browserless) {
        it('fails every corpus number without a request', async () => {
          const inputs = samples(subject, operation).filter(({ number }) => !HTTP_NUMBERS[subject]?.test(number));
          expect(inputs).not.toHaveLength(0);
          for (const sample of inputs) {
            const { adapter, requests } = harness(subject, browsers);
            const controller = new AbortController();
            const pending = lookup(adapter, sample, { signal: controller.signal });
            const outcome = await within(pending, SETTLE_MS);
            await finish(controller, pending);
            expect(outcome, JSON.stringify(sample)).toBe('failed');
            expect(requests(), JSON.stringify(sample)).toBe(0);
          }
        });
      } else {
        it('reaches its transport with a corpus number', async () => {
          expect(await reached()).not.toHaveLength(0);
        });
      }

      it('fails a lookup whose signal is aborted, without a request', async () => {
        for (const sample of browserless ? samples(subject, operation) : await reached()) {
          const { adapter, requests } = harness(subject, browsers);
          const pending = lookup(adapter, sample, { signal: AbortSignal.abort(new Error('caller cancelled')) });
          expect(await within(pending, SETTLE_MS), JSON.stringify(sample)).toBe('failed');
          expect(requests(), JSON.stringify(sample)).toBe(0);
        }
      });

      if (browserless) return;

      it("sends a carrier the host's User-Agent, a browser's or its app's", async () => {
        for (const sample of await reached()) {
          const { adapter, firstRequest, userAgents } = harness(subject, browsers);
          const controller = new AbortController();
          const pending = lookup(adapter, sample, { signal: controller.signal });
          await firstRequest;
          await finish(controller, pending);
          expect(userAgents().filter((sent) => sent !== HOST_USER_AGENT && sent !== APP_USER_AGENT[subject] && !(sent !== null && BROWSER_USER_AGENT.test(sent))),
            JSON.stringify(sample)).toEqual([]);
        }
      });

      it('aborts the requests in flight at once and starts no other', async () => {
        for (const sample of await reached()) {
          const { adapter, firstRequest, requests, running } = harness(subject, browsers);
          const controller = new AbortController();
          const pending = lookup(adapter, sample, { signal: controller.signal });
          await firstRequest;
          const started = requests();
          controller.abort(new Error('caller cancelled'));
          // Read at once: a request left to its own timeout is still running here.
          const left = running();
          expect(await within(pending, SETTLE_MS), JSON.stringify(sample)).toBe('failed');
          expect(left, JSON.stringify(sample)).toBe(0);
          expect(requests(), JSON.stringify(sample)).toBe(started);
        }
      });

      it('ends the lookup and its requests when the budget is spent', async () => {
        const [sample] = await reached();
        if (!sample) return;
        const { adapter, running } = harness(subject, browsers);
        const controller = new AbortController();
        const pending = lookup(adapter, sample, { signal: controller.signal, budgetMs: BUDGET_MS });
        const outcome = await within(pending, BUDGET_SETTLE_MS);
        // Read before the lookup is ended below, which would abort a request the budget left running.
        const left = running();
        await finish(controller, pending);
        expect(outcome).toBe('failed');
        expect(left).toBe(0);
      });

      if (operation !== 'track' || !Object.hasOwn(REGISTRY.factories, subject)) return;

      // The dispatch runs an adapter that does not declare `recordsSteps` in a runner of its own.
      it('reports a dispatched lookup to the recorder at most once', async () => {
        const [sample] = await reached();
        if (!sample) return;
        const { registry, recorder } = refused(subject, browsers);
        const controller = new AbortController();
        // The budget ends the wait of an adapter that retries a refused request.
        const pending = trackCarrier(subject, sample, { registry, recorder, universal: {} as UniversalTracker,
          signal: controller.signal, budgetMs: BUDGET_MS });
        const outcome = await within(pending, BUDGET_SETTLE_MS);
        await finish(controller, pending);
        expect(outcome).toBe('failed');
        expect(recorder.lookup.mock.calls.length).toBeLessThanOrEqual(1);
      });
    });
  });
});

it('drives synthetic numbers only for carriers whose corpus has no public number', () => {
  for (const carrier of Object.keys(UNSAMPLED)) {
    expect((corpus.get(carrier) ?? []).filter((record) => !['negative', 'quarantined'].includes(record.role)), carrier).toHaveLength(0);
  }
});
