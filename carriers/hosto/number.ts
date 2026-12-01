/**
 * The forwarders tracked on the NextSLS platform, by carrier id. Their trackers match a client's
 * reference whole, hyphens included ("XTSE2601-552"): without them the same characters name no shipment.
 */
export const NEXTSLS_CARRIERS: ReadonlySet<string> = new Set([
  '1j1log', 'anyangda', 'aohai-international', 'auhawk', 'baijing-logistics', 'baishun', 'baisiyu',
  'cbs-express', 'changfu-freight', 'fanou-lianyun', 'feitu', 'ges-dongfang-huanqiu', 'gorto',
  'haohui-logistics', 'heiliu', 'hexing-international', 'hongchen-lianyun', 'hongjie-logistics', 'hosto',
  'huanqiudi', 'jialin56', 'jiede-scm', 'jimi-cross-border', 'jingchenen', 'jiyuan-scm', 'jy-express',
  'kuaduobang', 'kunyuan', 'kya-kenya-shipping', 'lanjing', 'lantuotianxia', 'letong-cross-border',
  'lianyeint', 'licheng-international', 'meijia-cross-border', 'menghui-freight', 'onewhale', 'ouchi-scm',
  'ougu', 'ouke-cross-border', 'ppex', 'qianhai-gongxiang', 'qifly-logistics', 'qihang-cross-border',
  'saijing', 'saiyascm', 'senyu', 'shandianmao', 'shengda-cross-border', 'shenzhen-xinsu', 'shunsu',
  'tenghui', 'wanmeng', 'xiangtai', 'xinghuo-scm', 'xinguofeng', 'xuanfeng', 'xxz365', 'yiheng-international',
  'yingtai-cross-border', 'yinrui-freight', 'yinuoda', 'yitong-logistics', 'yiwu-jieda', 'yongshengda',
  'youlaiyouwang', 'yqs', 'yuanfeixing', 'yuanteng-yuntong', 'yundatong-truck', 'yuntuo', 'yunyi-scm',
  'zhixuan-yuncang', 'zhiye-scm', 'zhongnan-tongda',
]);

/** A shipment id or a client's reference as the tracking form takes it: 3 to 40 letters, digits, hyphens and underscores, with a digit. */
export const NEXTSLS_NUMBER = /^(?=[A-Z_-]*\d)[A-Z0-9_-]{3,40}$/;

/** A reference that holds a hyphen, uppercased and without spaces, as a NextSLS tracker takes it. */
export function nextSlsReference(raw: string): string | undefined {
  const reference = raw.replace(/\s/g, '').toUpperCase();
  return reference.includes('-') && NEXTSLS_NUMBER.test(reference) ? reference : undefined;
}
