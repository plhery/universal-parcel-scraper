import { describe, expect, it } from 'vitest';
import { courierFields, namedCourier, roundCourierFields } from './courier.js';

const PHONE = '13800000000';

describe('the courier a sentence names', () => {
  it.each([
    [`派件员: 示例（${PHONE}）`, { name: '示例', phone: PHONE }],
    [`【示例市示例区】的示例某（${PHONE}）正在为您派件（95000和13000号段的示例号码为圆通快递员专属号码）`, { name: '示例某', phone: PHONE }],
    [`示例开发区【示例某：${PHONE}】正在为您派件，95720为中通快递员外呼专属号码，请放心接听`, { name: '示例某', phone: PHONE }],
    [`示例长白二部 的业务员【长白二部-示例某,${PHONE}】正在为您派件`, { name: '示例某', phone: PHONE }],
    [`您的快件正在派送中，请您准备签收（快递员：示例某，联系电话：${PHONE}，营业部电话：0755-12345678）`, { name: '示例某', phone: PHONE }],
    [`快递员[示例][${PHONE}]正在派件`, { name: '示例', phone: PHONE }],
    ['快递员 Example Courier 正在派件 13800000000', { name: 'Example Courier', phone: PHONE }],
    [`快递员：示例·某某${PHONE} ，感谢您的配合`, { name: '示例·某某', phone: PHONE }],
    [`快件交给示例某，正在派送途中（联系电话：${PHONE},顺丰已开启“安全呼叫”保护您的电话隐私,请放心接听！）`, { name: '示例某', phone: PHONE }],
    [`到达：示例服务部示例路驿站 指定：示例某(${PHONE})派送`, { name: '示例某', phone: PHONE }],
    [`派送员-示例某（${PHONE}）正在派送`, { name: '示例某', phone: PHONE }],
    [`快件派送中，配送员为：示例某，电话：${PHONE}`, { name: '示例某', phone: PHONE }],
    [`派送人：示例某,${PHONE}`, { name: '示例某', phone: PHONE }],
    [`日日顺小哥：【示例甲】【${PHONE}】正在为您配送`, { name: '示例甲', phone: PHONE }],
    ['快递员示例某正在派件', { name: '示例某' }],
    ['快递员示例为您派件', { name: '示例' }],
    [`订单待快递员提货配送，请您耐心等待保持电话通畅，快递员【示例某${PHONE}】`, { name: '示例某', phone: PHONE }],
    [`您的快件已派送至【示例驿站】，自提点电话:0755-12345678，如有疑问请电联快递员【电话:${PHONE}】`, { phone: PHONE }],
    [`【示例站】的业务员 【*** ${PHONE}】正在派件`, { phone: PHONE }],
    [`【示例站】已出库,配送中,配送员为：***, 联系电话： ${PHONE}`, { phone: PHONE }],
    [`示例站 的【示例某】（${PHONE}）正在派件`, { name: '示例某', phone: PHONE }],
    [`【样本市】【示例站】的【示例某（${PHONE}）】正在派件`, { name: '示例某', phone: PHONE }],
    ['Your package is on the way; the courier is 【EXP-Example Courier，500000000】, please be patient.', { name: 'EXP-Example Courier', phone: '500000000' }],
    [`Out for delivery, the courier is 【Example Courier，${PHONE}】, please wait`, { name: 'Example Courier', phone: PHONE }],
    ['【Villa Uno】【SITE-Sur.pdv】El mensajero de J&T Express Mensajero Ejemplo está en camino a tu domicilio. Si requieres mayor información, contáctanos al 5500000000', { name: 'Mensajero Ejemplo' }],
    ['El mensajero de J&T Express Mensajero Ejemplo (5500000000) está en camino para entregar tu envío', { name: 'Mensajero Ejemplo', phone: '5500000000' }],
  ])('reads %s', (sentence, courier) => {
    expect(namedCourier(sentence)).toEqual(courier);
  });

  it('reads a phone without a name behind the role alone, and no branch, help line or masked phone as the courier’s', () => {
    expect(namedCourier(`您的快件已投递，如有问题请联系快递员:${PHONE}，投诉电话:0755-12345678`)).toEqual({ phone: PHONE });
    expect(namedCourier('快递员：示例某，联系电话：***********，营业部电话：0755-12345678')).toEqual({ name: '示例某' });
    expect(namedCourier('快递员【示例某】，网点电话：0755-12345678')).toEqual({ name: '示例某' });
    expect(namedCourier(`您的快件已到达【示例站】，电话：${PHONE}`)).toEqual({});
  });

  it.each(['快递员正在为您派送，请保持电话畅通', '快递小哥今日体温正常', '快件已交给快递员，正在派送途中', '您的快件将由快递员上门取件', 'The driver is out for delivery', 'DRIVER EN ROUTE',
    'Delivery to local courier', '【示例市】快件已到达 示例中转部', '95720为中通快递员外呼专属号码',
    'El mensajero de J&T Express Villa-DPA.pcp está en camino a tu domicilio. Si requieres mayor información, contáctanos al 5500000000',
    '¡Recolección exitosa!. El mensajero de J&T asignado Mensajero Ejemplo recolectó tu envío.'])('names nobody in %s', (sentence) => {
    expect(namedCourier(sentence)).toEqual({});
  });

  it('takes the newest courier with a name, from the scans of the round alone', () => {
    expect(courierFields([{ phone: PHONE }, null, { name: '示例', phone: '13900000000' }])).toEqual({ courier_name: '示例', courier_phone: '13900000000' });
    expect(courierFields([undefined, { phone: PHONE }])).toEqual({ courier_phone: PHONE });
    expect(courierFields([])).toEqual({});
    const collected = { description: `已揽收，业务员：示例某（${PHONE}）`, stage: 'accepted' };
    expect(roundCourierFields([collected])).toEqual({});
    expect(roundCourierFields([{ description: 'Delivered', original_description: '已签收', stage: 'delivered' },
      { description: 'Out for delivery', original_description: `派件员：示例（${PHONE}）`, stage: 'out_for_delivery' }, collected])).toEqual({ courier_name: '示例', courier_phone: PHONE });
    expect(roundCourierFields([{ description: 'Out for delivery', stage: 'out_for_delivery' }], () => `派件员：示例（${PHONE}）`)).toEqual({ courier_name: '示例', courier_phone: PHONE });
  });

  it('names no courier of a round the parcel has moved on from', () => {
    const round = (name: string) => ({ description: `派件员：${name}（${PHONE}）`, stage: 'out_for_delivery' });
    const moved = { description: '已到达集运仓', stage: 'in_transit' };
    expect(roundCourierFields([moved, round('示例甲')])).toEqual({});
    expect(roundCourierFields([{ description: 'Delivered', stage: 'delivered' }, moved, round('示例甲')])).toEqual({});
    // STO files the arrival at the courier's site at the round's own second.
    const at = { time: '2026-01-02T13:41:20+08:00' };
    expect(roundCourierFields([{ ...moved, ...at }, { ...round('示例甲'), ...at }])).toEqual({ courier_name: '示例甲', courier_phone: PHONE });
    expect(roundCourierFields([{ ...moved, time: '2026-01-02T14:00:00+08:00' }, { ...round('示例甲'), ...at }])).toEqual({});
    expect(roundCourierFields([{ description: '投递未成功', stage: 'failed_attempt' }, round('示例乙'), moved, round('示例甲')])).toEqual({ courier_name: '示例乙', courier_phone: PHONE });
  });
});
