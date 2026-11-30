import { describe, expect, it } from 'vitest';
import { withoutChineseMobiles } from './phone.js';

// Synthetic numbers, built so no long digit run appears in the source.
const mobile = ['139', '0000', '0000'].join('');
const other = ['158', '0000', '0001'].join('');
const landline = '0000-1234567';

describe('withoutChineseMobiles', () => {
  it.each([
    [`【示例网点】的示例（${mobile}）已取件,物流问题请联系：${landline}为您服务`, `【示例网点】的示例已取件,物流问题请联系：${landline}为您服务`],
    [`【示例网点】的快递员【驿站示例（${mobile}）】正在为您派送`, '【示例网点】的快递员【驿站示例】正在为您派送'],
    [`您的快件已到达【示例站】，电话：${mobile}`, '您的快件已到达【示例站】'],
    [`您的快件将由快递员示例上门取件，联系电话：${mobile}或${other}`, '您的快件将由快递员示例上门取件'],
    [`您的快件正在派送中，请您准备签收（快递员：示例，联系电话：${mobile}，营业部电话：${other}）。感谢`, '您的快件正在派送中，请您准备签收（快递员：示例）。感谢'],
    [`快件交给示例（电话:${mobile}），今日将为您派送，也可联系网点（电话：${landline}）或网点负责人（电话:${other}）,派送人：示例,电话:${mobile}`,
      `快件交给示例，今日将为您派送，也可联系网点（电话：${landline}）或网点负责人,派送人：示例`],
    [`包裹已签收！如有疑问请联系：驿站${mobile}，投诉电话：${landline}`, `包裹已签收！如有疑问请联系：驿站，投诉电话：${landline}`],
    [`请联系客服电话：【${landline},${mobile}|派件投诉电话】`, `请联系客服电话：【${landline}|派件投诉电话】`],
    [`准备派送，快递小哥正在网点理货装车，准备派件，派件员：示例，电话：+86 ${mobile}`, '准备派送，快递小哥正在网点理货装车，准备派件，派件员：示例'],
    [`Picked up at Example Warehouse, Courier: Example Name (${mobile}). For help, call 95000.`, 'Picked up at Example Warehouse, Courier: Example Name. For help, call 95000.'],
    [`Being delivered by Example (contact number: ${mobile}. Please answer the call.)`, 'Being delivered by Example (Please answer the call.)'],
  ])('drops the mobile number and what introduces it: %s', (text, expected) => {
    expect(withoutChineseMobiles(text)).toBe(expected);
  });

  it('keeps words without a mobile number as they are', () => {
    for (const text of [
      `【示例网点】的示例（${mobile.slice(0, 7)}****）已取件，`,
      `网点电话：${landline}，`,
      `运单号：${mobile}，已转运`,
      `示例${mobile}0已揽收`,
      `Item ${mobile} departed`,
      `Item JD${mobile} departed`,
      '  您的快件已签收  ',
    ]) expect(withoutChineseMobiles(text)).toBe(text);
  });

  it('leaves nothing of words that only give a number', () => {
    expect(withoutChineseMobiles(`电话：${mobile}`)).toBe('');
  });
});
