// Carrier-scoped Tencent jigsaw. Images and challenge URLs stay in memory.
export function readJtDragState() {
  const root = document.querySelector('#tcaptcha_transform_dy');
  const elements = ['.tencent-captcha-dy__verify-bg-img', '.tencent-captcha-dy__fg-item',
    '.tencent-captcha-dy__slider-block', '.tencent-captcha-dy__verify-slider-area']
    .map(selector => root?.querySelectorAll(selector));
  if (elements.some(list => list?.length !== 1)) return null;
  const [bg, piece, knob, track] = elements.map(list => list[0]);
  for (const e of [bg, piece, knob, track]) {
    if (e.getBoundingClientRect().width <= 0 || e.getBoundingClientRect().height <= 0) return null;
    for (let parent = e; parent; parent = parent.parentElement) {
      const style = getComputedStyle(parent);
      if (style.display === 'none' || style.visibility !== 'visible' || Number(style.opacity) < .99) return null;
    }
  }
  const rect = e => { const r = e.getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; };
  const b = rect(bg), p = rect(piece), k = rect(knob), t = rect(track);
  const styles = [bg, piece].map(e => getComputedStyle(e));
  // Piece and knob x change during a held drag; their assets, crop, y and
  // dimensions must remain those of the puzzle that was analysed.
  return { generation: JSON.stringify([styles.map(s => s.backgroundImage),
    styles.map(s => s.backgroundSize), styles.map(s => s.backgroundPosition),
    b, [p[1], p[2], p[3]], [k[1], k[2], k[3]], t, root.innerText]),
  pieceX: p[0], knobX: k[0] };
}

export async function readJtSlider() {
  const root = document.querySelector('#tcaptcha_transform_dy');
  const bg = root?.querySelector('.tencent-captcha-dy__verify-bg-img');
  const pieces = root?.querySelectorAll('.tencent-captcha-dy__fg-item');
  const knob = root?.querySelector('.tencent-captcha-dy__slider-block');
  const track = root?.querySelector('.tencent-captcha-dy__verify-slider-area');
  if (!bg || pieces?.length !== 1 || !knob || !track) return null;
  const piece = pieces[0];
  const rect = e => { const r=e.getBoundingClientRect(); return {x:r.x,y:r.y,width:r.width,height:r.height}; };
  const painted = e => {
    const r=e.getBoundingClientRect(); if(r.width<=0||r.height<=0)return false;
    for(let a=e;a;a=a.parentElement){const s=getComputedStyle(a);if(s.display==='none'||s.visibility!=='visible'||Number(s.opacity)<.99)return false;}
    return true;
  };
  if (![bg,piece,knob,track].every(painted)) return null;
  const initial = readJtDragState();
  if (!initial) return null;
  const css = [bg,piece].map(e=>getComputedStyle(e));
  const urls = css.map(s=>s.backgroundImage.match(/^url\(["']?(.*?)["']?\)$/)?.[1]);
  if (urls.some(u=>!u)) return null;
  const allowed = u => {try{const x=new URL(u);return x.protocol==='https:' && ['ca.turing.captcha.qcloud.com','turing.captcha.qcloud.com','turing.captcha.gtimg.com'].includes(x.hostname);}catch{return false;}};
  if (!urls.every(allowed)) return null;
  const images = await Promise.all(urls.map(async url=>{const im=new Image();im.crossOrigin='anonymous';im.src=url;await im.decode();return im;}));
  const [b,p,k,t]=[bg,piece,knob,track].map(rect);
  const [background,sprite]=images;
  if(background.width<100||background.width>1024||background.height>600||sprite.width>2048||sprite.height>2048)return null;
  const scale=background.width/b.width;
  const sizes=css[1].backgroundSize.split(' ').map(parseFloat);
  const pos=css[1].backgroundPosition.split(' ').map(parseFloat);
  if(sizes.length!==2||pos.length!==2||[...sizes,...pos].some(x=>!Number.isFinite(x)))return null;
  if(Math.abs(sizes[0]*scale-sprite.width)>1||Math.abs(sizes[1]*scale-sprite.height)>1)return null;
  const crop={x:-pos[0]*scale,y:-pos[1]*scale,width:Math.round(p.width*scale),height:Math.round(p.height*scale)};
  if(crop.width<20||crop.height<20||crop.width>160||crop.height>160||crop.x<0||crop.y<0||crop.x+crop.width>sprite.width+1||crop.y+crop.height>sprite.height+1)return null;
  const canvas=document.createElement('canvas');canvas.width=background.width;canvas.height=background.height;
  canvas.getContext('2d').drawImage(background,0,0);
  const rgba=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;
  const sub=document.createElement('canvas');sub.width=crop.width;sub.height=crop.height;
  sub.getContext('2d').drawImage(sprite,crop.x,crop.y,crop.width,crop.height,0,0,crop.width,crop.height);
  const alpha=sub.getContext('2d').getImageData(0,0,crop.width,crop.height).data;
  const signature=JSON.stringify([urls,css[1].backgroundPosition,css[1].backgroundSize,b,p,k,t]);
  // Re-read after asynchronous decode: a refreshed challenge cannot use old assets.
  const current=[bg,piece].map(e=>getComputedStyle(e).backgroundImage.match(/^url\(["']?(.*?)["']?\)$/)?.[1]);
  if(JSON.stringify(current)!==JSON.stringify(urls)||![bg,piece,knob,track].every(painted))return null;
  const dragState = readJtDragState();
  if (!dragState || dragState.generation !== initial.generation) return null;
  return { signature, generation: dragState.generation, background:{width:canvas.width,height:canvas.height,data:rgba},
    piece:{width:crop.width,height:crop.height,data:alpha},
    geometry:{scale,startX:(p.x-b.x)*scale,expectedY:(p.y-b.y)*scale,knob:k,track:t,piece:p,background:b} };
}

// The hole is the piece's own picture under one even shade. Where a spot is the piece times one factor,
// colour for colour, the piece belongs there, however plain or repeated the scenery around it.
export function locateJtSlider(challenge) {
  const {background:b,piece:p,geometry:g}=challenge;
  const opaque=(x,y)=>x>=0&&y>=0&&x<p.width&&y<p.height&&p.data[(y*p.width+x)*4+3]>240;
  const points=[],tones=[];let own=0;
  for(let y=0;y<p.height;y++)for(let x=y%2;x<p.width;x+=2){
    if(![[0,0],[-1,0],[1,0],[0,-1],[0,1]].every(([dx,dy])=>opaque(x+dx,y+dy)))continue;
    points.push((y*b.width+x)*4);
    for(let c=0;c<3;c++){const v=p.data[(y*p.width+x)*4+c];tones.push(v);own+=v*v;}
  }
  if(points.length<100||points.length>p.width*p.height*.44||!own)return {ok:false,reason:'unsupported_alpha'};
  const row=Math.round(g.expectedY),spots=[];
  for(let y=Math.max(0,row-2);y<=Math.min(b.height-p.height,row+2);y++){
    for(let x=Math.max(0,Math.ceil(g.startX+8*g.scale));x<=b.width-p.width;x++){
      const origin=(y*b.width+x)*4;let cross=0,there=0,i=0;
      for(const point of points)for(let c=0;c<3;c++){const v=b.data[origin+point+c];cross+=v*tones[i++];there+=v*v;}
      const shade=Math.min(.5,Math.max(.15,cross/own));
      spots.push({x,y,shade,error:Math.sqrt(Math.max(0,there-2*shade*cross+shade*shade*own)/tones.length)});
    }
  }
  spots.sort((a,b)=>a.error-b.error);
  const spot=spots[0];if(!spot)return {ok:false,reason:'no_candidate'};
  // In levels of 255. A second spot that fits nearly as well leaves the puzzle unread.
  const next=spots.find(s=>Math.abs(s.x-spot.x)>8*g.scale)?.error??255;
  const distance=(spot.x-g.startX)/g.scale;
  const remaining=g.track.x+g.track.width-g.knob.x-g.knob.width;
  return {ok:spot.error<=6&&next>=10&&distance>=8&&distance<=remaining,spot,next,distance,remaining,
    start:{x:g.knob.x+g.knob.width/2,y:g.knob.y+g.knob.height/2}};
}
