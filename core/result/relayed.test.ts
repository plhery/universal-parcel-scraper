import { describe, expect, it } from 'vitest';
import { holdingPoint, leftAt, namedSigner, relayedFields } from './relayed.js';

const PHONE = '13800000000';

describe('who a sentence says took a parcel', () => {
  it.each([
    ['已签收(丰巢签收),感谢使用顺丰,期待再次为您服务（主单总件数：1件）', '丰巢'],
    ['已签收,本人签收', '本人'],
    ['已签收:示例某,感谢使用顺丰', '示例某'],
    [`已签收,他人代收：示例小区门卫,投递员:示例乙,电话:${PHONE}`, '示例小区门卫'],
    [`【示例市】您的包裹已送达签收，由本人签收，如有疑问您可以联系快递员【示例乙，${PHONE}】`, '本人'],
    [`您的快件已投递，收件人:示例店代收。如遇找不到包裹等问题，请联系快递员:${PHONE}`, '示例店'],
    ['【示例市】您的快件已投递，收件人:示例某，如有疑问请电联快递员', '示例某'],
    [`已签收/签收人：示例某/电话${PHONE}`, '示例某'],
    [`已签收，签收人：示例某 ${PHONE}`, '示例某'],
    ['您的快件已被【本人】【签收】，如有疑问', '本人'],
    [`您的快件已派送至本人，如有疑问请电联快递员【示例乙，电话：${PHONE}】`, '本人'],
    [`已签收 : 由 示例某。(示例某 ) 代签收，如有问题联系示例乙(${PHONE})`, '示例某'],
    ['您的快件已由门卫代收，感谢您使用快达物流', '门卫'],
    ['您的快件已签收【示例驿站】，如有疑问请电联快递员', '示例驿站'],
    ['已签收，签收人【示例某】，联系电话：025-12345678', '示例某'],
    ['快件已被签收，签收人（本人）', '本人'],
    ['【示例市】您的快件已签收，签收人：本人。', '本人'],
    [`快件已签收，签收人是：示例某，投递员：示例乙，电话 ${PHONE}`, '示例某'],
    ['[示例市]您的快件代签收（保安/门卫签收），如有疑问请电联快递员【，电话：】', '保安/门卫'],
    ['[示例市]您的快件已由示例某签收，如有疑问', '示例某'],
    ['示例市示例公司 已签收 签收人:本人签收拍照签收。快件已送达', '本人'],
    ['【示例市】快件已签收 签收人: 收发室 感谢使用', '收发室'],
    ['示例营业部，已签收，签收人类型：本人', '本人'],
    ['您的快件已妥收【本人签收，示例某】', '示例某'],
    ['货物已由示例某提货签收', '示例某'],
    ['货物已签收，签收人示例某', '示例某'],
    ['【示例市】办理提货；签收人[示例某]', '示例某'],
    ['示例市|示例市【示例分部】，示例某 已签收', '示例某'],
    ['快件已被 示例某 签收', '示例某'],
  ])('reads %s', (sentence, name) => {
    expect(namedSigner(sentence)).toBe(name);
  });

  it.each(['已签收,他人代收', '客户签收: 已签收', '已签收，签收人凭取件码签收', '配送完毕,客户已签收,签收人：***', '快件已签收，签收人【APP图片】，签收站点【示例】',
    '您的邮件已代签收【寄件人签收】，成功退回至寄件人', '已签收，签收人：寄件人', '快件已签收。如有疑问请联系 13900000000。', '包裹由顺丰签收中',
    '已签收，签收人：发货人', '已签收，签收人：商家', '已签收，签收人：无', '已签收，签收人：未知', '已签收：共12箱', '已签收，签收人：3件', '已签收，签收人：详见POD', '已签收，签收人：N/A', '签收人是【入仓签收】',
    '签收人在【示例站】取件', '【示例分部】，您的快件 已签收', '【示例分部】，快件 已签收'])('names nobody in %s', (sentence) => {
    expect(namedSigner(sentence)).toBe('');
  });
});

describe('the point a sentence says holds a parcel', () => {
  it.each<readonly [sentence: string, point: string]>([
    [`[示例市]快件已交接给顺丰合作点(示例快递店，联系电话：${PHONE}，地址：示例路1号），请凭取货信息前往合作点领取您的快递。`, '示例快递店\n示例路1号'],
    [`快件已由【示例乙，${PHONE}】送达【示例服务站】暂放，【取件地址：示例路1号，营业时间09:00-19:30】，请及时取件。`, '示例服务站\n示例路1号'],
    [`您的快递已由【示例乙，${PHONE}】送达，签收人在【示例服务站】取件。`, '示例服务站'],
    [`快件到达【示例站，二部】，自提点电话:${PHONE}，请您凭取件码领取快件`, '示例站，二部'],
    [`您的快件已派送至【示例驿站】，自提点电话:${PHONE}，请您凭取件码领取快件`, '示例驿站'],
    [`您的快件已派送至【示例驿站(电话：${PHONE})】，自提点电话:${PHONE}，请您凭取件码领取快件`, '示例驿站'],
    ['您的快件已到达[代收点](示例驿站)示例路1号，请及时取件，如有取件码问题', '示例驿站\n示例路1号'],
    ['您的快件已到达[代收点](示例路1号示例店)示例路1号，请及时取件', '示例路1号示例店'],
    [`您的快件已领取，收件人在[代收点](示例驿站)取件，如有疑问请联系站点：${PHONE}`, '示例驿站'],
    ['[示例市]快件已暂存至示例小区驿站，请及时取件', '示例小区驿站'],
    ['快件已存放至示例市示例街丰巢快递柜，取件码：A1234', '示例市示例街丰巢快递柜'],
    ['您的快件已暂存至示例小区1号丰巢柜，地址：示例小区1号丰巢柜，请及时领取签收', '示例小区1号丰巢柜'],
    ['快件已由示例快递站(示例路旁10米，上班9点-18.30分)暂存，可凭取件码到站取件', '示例快递站\n示例路旁10米'],
    ['您的快件已暂存至示例站(08点00-19点00)(示例路1号)，请及时领取签收', '示例站\n示例路1号'],
    ['您的快件已签收，收件人凭取件码在【示例站(08点00-19点00)(示例路1号)】领取', '示例站\n示例路1号'],
    ['快件已在 丰巢 的【示例小区南门柜】暂放', '示例小区南门柜'],
    ['快件已暂存至示例驿站1号楼101室，请及时取件', '示例驿站1号楼101室'],
    ['您的包裹已存放至【示例便利店东门口】（取件码：1-2-3003），请及时取件', '示例便利店东门口'],
    ['您的包裹已存放至【示例驿站】（营业时间08:00-21:00），请及时取件', '示例驿站'],
    ['您的快件已暂存至示例花园1号柜，地址：示例路1号 取件码：0-0-0000，请及时领取签收', '示例花园1号柜\n示例路1号'],
    ['您的快件已暂存至示例站（示例路1号，凭取件码：0-0-0000），请及时取件', '示例站\n示例路1号'],
    ['您的快件已到达[示例驿站]示例园12号 取件码：0-0-0000，请及时取件', '示例驿站\n示例园12号'],
    ['快件已暂存至示例服务站2栋101室，请及时取件', '示例服务站2栋101室'],
    ['您的包裹已存放至【示例驿站】（示例路1号 08:00-21:00），请及时取件', '示例驿站\n示例路1号'],
    ['您的包裹已存放至【示例驿站】，地址：示例路1号，时间：08:00-21:00，请及时取件', '示例驿站\n示例路1号'],
    ['您的包裹已存放至【示例驿站】，地址：示例路1号示例女士服装店，请及时取件', '示例驿站\n示例路1号示例女士服装店'],
    ['您的包裹已存放至【示例驿站】（门卫室 取件码：0-0-0000），请及时取件', '示例驿站\n门卫室'],
    ['您的快件已暂存至示例便利店(服务热线00000000)(示例路1号)，请及时领取签收', '示例便利店\n示例路1号'],
    // What stands before the code can be the recipient, the hours or the request.
    ...['王先生 ', '示例乙，', '尾号0000，', '08:00-21:00，', '请及时取件，'].map((words) => [`您的包裹已存放至【示例驿站】（${words}取件码：0-0-0000），请及时取件`, '示例驿站'] as const),
  ])('reads %s', (sentence, point) => {
    expect(holdingPoint(sentence)).toBe(point);
  });

  it.each(['您的快件已暂存至代收点，请及时取件', '快件已暂存至示例小区3栋501室门口鞋柜，请及时取件', '快件已暂存至示例小区3栋电表箱内，请及时取件', '快件已暂存至示例小区3栋501室内，请及时取件', '快件已存放至【家门口】', '快件已到达【示例转运中心】', '快件已由兔兔快递员示例乙送达代收点暂存,请及时取件', '快件已由派件员示例乙放入代收点暂存', '快件已存放至收件人家中', '您的快件已派送至本人', '已签收，签收人凭取件码签收'])('names no point in %s', (sentence) => {
    expect(holdingPoint(sentence)).toBe('');
  });
});

it('reads where a courier left a parcel', () => {
  expect(leftAt('您的快件已派送成功（家门口），如有疑问请电联快递员')).toBe('家门口');
  expect(leftAt('[示例市]经客户同意，快件已放在（门卫），如有疑问请电联快递员')).toBe('门卫');
  expect(leftAt('您的快件已由【家门口】 收取，如遇问题请联系快递员')).toBe('家门口');
  expect(leftAt('您的快件已送达至【店里】，快递员：示例乙')).toBe('店里');
  expect(leftAt('已签收,协议信箱：示例信箱,投递员:示例乙')).toBe('协议信箱：示例信箱');
  expect(leftAt('派送成功（示例先生家门口）')).toBe('示例先生家门口');
  expect(leftAt('派送成功（10:30放门口）')).toBe('10:30放门口');
  expect(leftAt('已签收,本人签收')).toBe('');
  expect(leftAt(`派送成功（电话${PHONE}）`)).toBe('');
});

describe('the fields the sentences of a delivery fill', () => {
  const round = { stage: 'out_for_delivery', description: `快递员：示例乙，电话：${PHONE}，正在派件` };
  const waiting = { stage: 'ready_for_pickup', description: '快件已存放至示例小区丰巢柜，取件码：A1234' };
  const delivered = { stage: 'delivered', description: '已签收，签收人：示例某' };

  it('names the signer and the point of a delivered parcel, without its old code', () => {
    expect(relayedFields([delivered, waiting, round], 'delivered')).toEqual({ signed_by: '示例某', pickup_point: '示例小区丰巢柜', courier_name: '示例乙', courier_phone: PHONE });
  });

  it('gives the point and its code while the parcel waits, and neither once it has moved on', () => {
    expect(relayedFields([waiting, round], 'ready_for_pickup')).toEqual({ pickup_point: '示例小区丰巢柜', pickup_code: 'A1234', courier_name: '示例乙', courier_phone: PHONE });
    const collectable = { stage: 'ready_for_pickup', description: '已放入快递柜，提货码：A1234' };
    expect(relayedFields([collectable], 'ready_for_pickup')).toEqual({ pickup_code: 'A1234' });
    expect(relayedFields([waiting], 'returning')).toEqual({});
    expect(relayedFields([delivered], 'in_transit')).toEqual({});
  });

  it('takes nothing from the leg that brought the parcel to a forwarder’s warehouse', () => {
    const left = { stage: 'delivered', description: '您的快件已派送成功（仓库前台）' };
    const flown = { stage: 'in_transit', description: 'Departed from airport' };
    const abroad = (stage: string) => ({ stage, description: 'The parcel is with the last carrier' });
    for (const stage of ['in_transit', 'out_for_delivery', 'ready_for_pickup', 'delivered']) {
      expect(relayedFields([abroad(stage), flown, left, delivered, waiting, round], stage), stage).toEqual({});
    }
    expect(relayedFields([delivered, round, flown, left, waiting], 'delivered')).toEqual({ signed_by: '示例某', courier_name: '示例乙', courier_phone: PHONE });
  });

  it('takes neither the signer nor the point of before a new round', () => {
    const unsigned = { stage: 'delivered', description: '已签收' };
    const kept = { stage: 'ready_for_pickup', description: '您的快件已暂存' };
    expect(relayedFields([unsigned, round, waiting, delivered], 'delivered')).toEqual({ courier_name: '示例乙', courier_phone: PHONE });
    expect(relayedFields([kept, round, waiting], 'ready_for_pickup')).toEqual({ courier_name: '示例乙', courier_phone: PHONE });
  });

  it('names no courier once the parcel went back', () => {
    expect(relayedFields([{ stage: 'returned', description: '退件已签收' }, round], 'returned')).toEqual({});
  });

  it('keeps the address of the point where the scan of the collection names it alone', () => {
    const arrived = { stage: 'ready_for_pickup', description: '您的快件已到达[代收点](示例驿站)示例路1号，请及时取件' };
    const collected = { stage: 'delivered', description: '您的快件已领取，收件人在[代收点](示例驿站)取件' };
    expect(relayedFields([collected, arrived], 'delivered')).toEqual({ pickup_point: '示例驿站\n示例路1号' });
  });

  it('reads a scan’s whole sentence where the adapter shows it cut', () => {
    const cut = { stage: 'delivered', description: '已签收' };
    expect(relayedFields([cut], 'delivered', (event) => (event === cut ? '快件已派送成功（家门口）' : undefined))).toEqual({ delivery_note: '家门口' });
    expect(relayedFields([cut], 'delivered')).toEqual({});
  });
});
