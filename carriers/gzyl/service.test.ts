import { describe, expect, it } from 'vitest';
import { hualeiServiceName } from './service.js';

describe('hualeiServiceName', () => {
  it("gives a tenant's product name in English", () => {
    expect([
      '欧洲DHL快线-A', '欧洲DHL慢线-A', '欧洲DHL带电-A', '欧洲联邦FedEx-带电-A', '欧洲卡航-A', '美国空派-F大货-A',
      '墨西哥专线-特敏-A', 'YL全球通PD', 'MTS全球小包', 'KK轨迹定制版A', '欧美服装专线小包-F(包税)HYYT', '欧美标准专线(普+特)-Example',
      '澳加小包-P', '法国-Colissimo服装', 'DHL-欧洲双清快线', '欧洲特快专线', '香港联邦-A', '加拿大专线小包-A', '美国商派服装', '全球鞋包-M', '巴西专线小包-普货',
      '全球挂号小包(带电)', '欧洲小国家专线', '联派达欧英快线-F', '美国准时专线(普+特)-MY',
    ].map(hualeiServiceName)).toEqual([
      'Europe DHL Express Line-A', 'Europe DHL Economy Line-A', 'Europe DHL Battery-A', 'Europe FedEx-Battery-A', 'Europe Road Freight-A',
      'US Air Freight-F Bulk Cargo-A', 'Mexico Line-Sensitive-A', 'YL Global PD', 'MTS Global Small Parcel', 'KK Custom Tracking A',
      'Europe and US Apparel Line Small Parcel-F(Duties Paid)HYYT', 'Europe and US Standard Line(General+Special)-Example',
      'Australia and Canada Small Parcel-P', 'France-Colissimo Apparel', 'DHL-Europe Double Clearance Express Line', 'Europe Priority Line',
      'Hong Kong FedEx-A', 'Canada Line Small Parcel-A', 'US Commercial Delivery Apparel', 'Global Shoes and Bags-M', 'Brazil Line Small Parcel-General Goods',
      'Global Registered Small Parcel(Battery)', 'Europe Smaller Countries Line', 'Lianpaida Europe and UK Express Line-F',
      'US On-Time Line(General+Special)-MY',
    ]);
  });

  it('keeps a name it cannot translate whole, and one with no Chinese, as written', () => {
    expect(hualeiServiceName('欧洲合成专线-A')).toBe('欧洲合成专线-A');
    expect(hualeiServiceName('Synthetic Line PD')).toBe('Synthetic Line PD');
  });
});
