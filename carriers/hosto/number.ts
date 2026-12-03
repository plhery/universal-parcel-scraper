/**
 * The forwarders tracked on the NextSLS platform, by carrier id. Their trackers match a client's
 * reference whole, hyphens included ("XTSE2601-552"): without them the same characters name no shipment.
 */
export const NEXTSLS_CARRIERS: ReadonlySet<string> = new Set([
  '1j1log', 'anyangda', 'aohai-international', 'auhawk', 'baicheng-international', 'baijing-logistics',
  'baisheng-international', 'baishun', 'baisiyu', 'bocheng-cross-border', 'bondex', 'cbs-express', 'changfu-freight',
  'chaoju-international', 'chenda-supply-chain', 'chuanqi-international',
  'damuzhi', 'deshao-international', 'fanou-lianyun', 'feitu', 'ges-dongfang-huanqiu', 'gorto',
  'haohui-logistics', 'heiliu', 'hengchuang-gonghang', 'hengpai-international', 'hengxin-freight',
  'hexing-international', 'hongchen-lianyun',
  'hongji-international', 'hongjie-logistics', 'hosto', 'huanqiudi', 'jiaduobao', 'jialin56', 'jiameixing',
  'jiayun-hongtong', 'jiede-scm',
  'jienuoda', 'jifeng-international', 'jimi-cross-border', 'jingchenen', 'jingyao-logistics', 'jiyuan-scm',
  'jy-express', 'kuaduobang', 'kunyuan',
  'kya-kenya-shipping', 'lanjing', 'lantuotianxia', 'letong-cross-border', 'lianyeint',
  'licheng-international', 'meichang-international', 'meijia-cross-border', 'menghui-freight', 'onewhale',
  'ouchi-scm', 'ougu',
  'ouke-cross-border', 'pengbida', 'ppex', 'qianhai-gongxiang', 'qifly-logistics', 'qihang-cross-border',
  'qingyuan-international', 'qiruida-international', 'saijing',
  'saiyascm', 'senyu', 'shandianmao', 'shengchang-tongda', 'shengda-cross-border', 'shenzhen-xinsu',
  'shenzhen-yitong', 'shunsu',
  'telai-freight', 'tenghui', 'tongyang-dahai', 'tuobao-freight', 'wanmeng', 'weiyida', 'xiangtai',
  'xinghuo-scm',
  'xingmu-international', 'xinguofeng', 'xuanfeng', 'xuxinda-international', 'xxz365', 'yaoyuan-supply-chain',
  'yiheng-international', 'yingmei-cross-border', 'yingtai-cross-border',
  'yinrui-freight', 'yinuoda', 'yitong-logistics', 'yiwu-hongyu', 'yiwu-jieda', 'yongshengda',
  'youji-international', 'youlaiyouwang', 'yqs',
  'yuanfeixing', 'yuanteng-yuntong', 'yuehangtong', 'yundatong-truck', 'yuntuo', 'yunyi-scm',
  'zhixuan-yuncang', 'zhiye-scm', 'zhongfeiyang', 'zhongle-freight', 'zhongmao-supply-chain',
  'zhongnan-tongda', 'zhongtuanyun',
]);

/** A shipment id or a client's reference as the tracking form takes it: 3 to 40 letters, digits, hyphens and underscores, with a digit. */
export const NEXTSLS_NUMBER = /^(?=[A-Z_-]*\d)[A-Z0-9_-]{3,40}$/;

/** A reference that holds a hyphen, uppercased and without spaces, as a NextSLS tracker takes it. */
export function nextSlsReference(raw: string): string | undefined {
  const reference = raw.replace(/\s/g, '').toUpperCase();
  return reference.includes('-') && NEXTSLS_NUMBER.test(reference) ? reference : undefined;
}
