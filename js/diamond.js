// Batting view. Cache the stadium at device resolution; only moving objects
// are repainted on each frame. Coordinates are relative to the canvas.
const tau = 2 * Math.PI;
const clamp = x => Math.min(1, Math.max(0, x));
const ease = x => clamp(x) ** 2 * (3 - 2 * clamp(x));
function oval(c, x, y, a, b, color) {
  c.beginPath(); c.ellipse(x, y, a, b, 0, 0, tau); c.fillStyle = color; c.fill();
}
function path(c, color, ...points) {
  c.beginPath(); c.moveTo(...points[0]);
  for (let i = 1; i < points.length; i++) c.lineTo(...points[i]);
  c.closePath(); c.fillStyle = color; c.fill();
}
function line(c, color, thickness, ...points) {
  c.beginPath(); c.moveTo(...points[0]);
  for (let i = 1; i < points.length; i++) c.lineTo(...points[i]);
  c.strokeStyle = color; c.lineWidth = thickness; c.stroke();
}
function gradient(c, y, end, ...colors) {
  const g = c.createLinearGradient(0, y, 0, end);
  colors.forEach((color,i) => g.addColorStop(i / (colors.length - 1), color));
  return g;
}

export function stadium(w,h,dpr) {
  const layer = document.createElement('canvas');
  layer.width = Math.max(1, Math.round(w*dpr));
  layer.height = Math.max(1, Math.round(h*dpr));
  const c = layer.getContext('2d');
  c.scale(dpr, dpr);
  let seed = 51;
  const rand = () => (seed = (Math.imul(seed,1664525) + 1013904223) >>> 0) / 4294967296;
  const mid = w/2;
  c.fillStyle = gradient(c,0,h*.26,'#182f61','#5768a2','#fb9984','#ffdc9b');
  c.fillRect(0,0,w,h);
  // Distant skyline, floodlights, two tiers of stands and an outfield wall.
  for(let x=0; x<w; x+=13) {
    const y = h*(.13+rand()*.065);
    c.fillStyle='#34436a'; c.fillRect(x,y,14,h*.10);
    c.fillStyle='#fdd89d'; c.fillRect(x+4,y+5,2,2);
  }
  for(const x of [w*.14,w*.86]) {
    const y=.085*h, k=Math.min(h/320,w/300);
    c.save(); c.translate(x,y); c.scale(k,k);
    line(c,'#243055',3,[0,0],[0,65]);
    c.fillStyle='#203350'; c.fillRect(-20,-8,40,16);
    const flare=c.createRadialGradient(0,0,0,0,0,55);
    flare.addColorStop(0,'#dcf8ffde'); flare.addColorStop(1,'#a8ceff00');
    oval(c,0,0,55,55,flare);
    for(let j=-3;j<=3;j++) for(let i=-1;i<=1;i++) oval(c,j*5,i*4.5,1.9,1.9,'#ffffef');
    c.restore();
  }
  for(const y of [.18,.24]) {
    c.fillStyle='#213558'; c.fillRect(0,h*y,w,h*.07);
    for(let i=0;i<w*1.1;i++) {
      const x=rand()*w;
      if((x/w*11)%1<.09 || Math.abs(x-mid)<w*.064) continue;
      c.fillStyle=['#879eca','#ed9e76','#ece6d5','#536099','#b04662'][i%5];
      c.fillRect(x,(y+.007+.042*rand())*h,1+rand()*2,2);
    }
    c.fillStyle='#96b6c8'; c.fillRect(0,h*(y+.055),w,1.5);
  }
  c.fillStyle='#112f45'; c.fillRect(0,h*.30,w,h*.045);
  c.fillStyle='#ffda68'; c.fillRect(0,h*.30,w,2);
  c.fillStyle=gradient(c,h*.34,h,'#34734b','#368556','#1c5a40');
  c.fillRect(0,h*.34,w,h*.66);
  for(let j=-8;j<8;j+=2){
    path(c,'#cbfb9618',[mid+j*w*.055,h*.34],[mid+(j+1)*w*.055,h*.34],
      [mid+(j+1)*w*.38,h],[mid+j*w*.38,h]);
  }
  const spread = Math.min(w,h*1.18);
  const dirt = gradient(c,h*.42,h,'#d5a673','#bb7448','#995031');
  oval(c,mid,h*.458,spread*.155,h*.035,dirt);
  c.fillStyle='#eadbca'; c.fillRect(mid-spread*.034,h*.453,spread*.068,h*.008);
  oval(c,mid,h*1.04,spread*.56,h*.33,dirt);
  c.fillStyle='#63372c36';
  for(let j=0;j<1350;j++) {
    const x=rand()*2-1, y=rand();
    if(x*x+y*y<1) c.fillRect(mid+x*spread*.56,h*(1.04-y*.33),1.2, .8);
  }
  for(const dir of [-1,1]){
    line(c,'#fff3cdcc',2,[mid+dir*.047*spread,.845*h],[mid+dir*spread*.87,.365*h]);
    line(c,'#f9d9bdbf',2,[mid+dir*.13*spread,h],[mid+dir*.09*spread,.77*h],
      [mid+dir*.24*spread,.77*h],[mid+dir*.34*spread,h]);
  }
  const a=spread*.072;
  path(c,'#fff4db',[mid-a,.84*h],[mid+a,.84*h],[mid+a*1.1,.88*h],[mid,.914*h],[mid-a*1.1,.88*h]);
  return layer;
}

function pitcher(c,w,h,p) {
  // Lift the lead leg, stride onto it, then follow through across the torso.
  const lift=Math.sin(Math.PI*clamp(p/.19));
  const reach=ease((p-.10)/.13), follow=ease((p-.23)/.19);
  const x=reach*3+follow*4, y=reach*2+follow*5;
  c.save(); c.translate(w/2,h*.457); const k=Math.min(w/278,h/370); c.scale(k,k);
  c.lineCap='round'; c.lineJoin='round';
  oval(c,2,0,24,3.5,'#3b202b70');
  const dark='#112442', kit='#f3f3ed';
  for(const side of [-1,1]) {
    const foot=side>0 ? [8+reach*9,-1-lift*16] : [-6-follow*6,-1-follow*8];
    const knee=[side*(6+reach*6),-14-(side>0?lift*16:0)];
    const hip=[x+side*3,-27+y*.65];
    line(c,dark,8,hip,knee,foot); line(c,kit,6,hip,knee,foot);
    line(c,dark,5,foot,[foot[0]+side*4,foot[1]+1]);
  }
  const shoulder=[x,-42+y];
  line(c,dark,18,shoulder,[x,-29+y*.65]);
  line(c,'#f7f4e7',15,shoulder,[x,-29+y*.65]);
  line(c,'#d53941',1.4,[x,-44+y],[x,-28+y*.65]);
  const hand=[-8-7*reach+24*follow,-35-17*reach+31*follow];
  line(c,dark,7,[x-5,-42+y],[-13+follow*12,-38-5*reach+13*follow],hand);
  line(c,'#efb18b',4,[-13+follow*12,-38-5*reach+13*follow],hand);
  const glove=[x+2+reach*11-follow*9,-37+follow*12];
  line(c,'#b1253b',6,[x+6,-43+y],[x+13,-36+y],glove);
  oval(c,...glove,6,7,'#603529'); oval(c,glove[0]-1,glove[1]-1,4,5,'#a25e38');
  oval(c,x,-51+y,7,8,dark); oval(c,x,-50+y,6,6,'#ffca9a');
  oval(c,x,-55+y,7,4.8,'#dd3945'); line(c,'#9b2138',3,[x-7,-53+y],[x+7,-53+y]);
  for(const side of [-1,1]) oval(c,x+side*2.7,-50+y,.95,1.25,dark);
  if(p<.23) oval(c,...hand,2.7,2.7,'#fff7df');
  c.restore();
}

// Perspective is evaluated in normalized time. Release and contact still occur
// at the same moments regardless of viewport or pitch duration.
export function pitchPoint(t,w,h) {
  // The late-hit window stays visible below the target without clipping the ball.
  const raw = Math.max(0, (t - .23) / .77);
  const u = raw <= 1 ? raw : 1 + .105 * Math.tanh((raw - 1) / .105);
  const k = u / (1.65 - .65 * u);
  const scale = Math.min(w/278,h/370);
  const start = h*.457 - 52*scale;
  const y=start + (.79*h-start)*k - .095*h*4*u*(1-u);
  return { x:w/2-15*scale*(1-k), y, ground:h*(.457+.42*k), r:3*scale + (Math.min(17,h*.053)-3*scale)*k };
}

export function hitPoint(t,w,h,kind,dir) {
  const u=clamp(t), depth=u/(.29+.71*u);
  const homer = kind==='hr';
  // Project the longer flight past the grass. The seats are raised above
  // the projected ground, so a homer still has height when it reaches them.
  const ground=h*(.877-(homer ? .57 : .52)*depth);
  const lift=homer ? depth*(.072+.68*(1-u)) : .17*4*u*(1-u);
  return { x:w*(.5+dir*.32*depth), y:ground-h*(.087*(1-depth)+lift),
    ground, r:Math.min(17,h*.053)*(1-.84*depth) };
}

const contactTime = .10;
const arrivalTime = 1.20;

// Start each swing at the last displayed pitch angle, even on an early tap.
export function seamAngle(phase, elapsed, duration, trigger, kind, reduce) {
  if (reduce || !Number.isFinite(elapsed)) return 0;
  if (phase === 'pitch') {
    if (!Number.isFinite(duration) || duration <= 0) return 0;
    return elapsed / duration * 18;
  }
  if (phase === 'result') {
    const base = Number.isFinite(trigger) ? trigger * 18 : 0;
    const e = Math.max(0, Math.min(elapsed, arrivalTime));
    if (e <= contactTime) return base + 12 * e;
    return base + 12 * contactTime + (e - contactTime) * (kind === 'hr' ? -24 : -16);
  }
  return 0;
}

function baseball(c,{x,y,ground,r},angle,shadow=1) {
  const gap=Math.max(0,ground-y);
  const penumbra=r+gap*.052;
  if (shadow>0) {
    oval(c,x+gap*.08,ground,penumbra,penumbra*.28,'rgba(10,18,39,'+(.50*shadow/(1+gap*.022))+')');
  }
  const g=c.createRadialGradient(x-r*.33,y-r*.48,0,x,y,r);
  g.addColorStop(0,'#fff'); g.addColorStop(.6,'#fffaed'); g.addColorStop(1,'#9daabd');
  oval(c,x,y,r,r,g);
  c.lineWidth=1; c.strokeStyle='#3c345d'; c.stroke();
  if(r<4) return;
  c.save(); c.clip(); c.translate(x,y); c.rotate(angle);
  for(const side of [-1,1]) {
    c.beginPath(); c.arc(r*side*1.49,0,r*1.10,0,tau);
    c.strokeStyle='#b62436'; c.lineWidth=Math.max(.9,r*.09); c.stroke();
    if(r>7) for(let i=-3;i<=3;i++){
      const a=i*.23;
      const sx=side*r*(1.49-1.10*Math.cos(a)), sy=r*1.10*Math.sin(a);
      line(c,'#bd303e',1,[sx-r*.10,sy-r*.05],[sx+r*.10,sy+r*.05]);
    }
  }
  c.restore();
}

export function swingPoint(t,w,h,kind,dir,trigger) {
  if (t >= contactTime) return hitPoint((t-contactTime)/(arrivalTime-contactTime),w,h,kind,dir);
  const start = pitchPoint(trigger,w,h);
  const end = hitPoint(0,w,h,kind,dir);
  const a = ease(t/contactTime);
  // Start at the last displayed pitch, even for an early or a late swing.
  const mix = key => start[key] + (end[key] - start[key]) * a;
  return { x:mix('x'), y:mix('y'), r:mix('r'), ground:mix('ground') };
}

export function drawAtBat(c,field,w,h,phase,elapsed,duration,kind,dir,reduce,trigger=1) {
  c.drawImage(field,0,0,w,h);
  const p=phase==='pitch'?elapsed/duration:phase==='result'?1:0;
  pitcher(c,w,h,reduce ? .32 : p);
  const mid=w/2, cy=.79*h, scale=Math.min(1,h/245,w/225);
  if(phase!=='result') {
    c.beginPath(); c.ellipse(mid,cy,35*scale,19*scale,0,0,tau);
    c.strokeStyle='#50320aaa'; c.lineWidth=7*scale; c.stroke();
    c.strokeStyle='#ffe156'; c.lineWidth=4*scale; c.stroke();
    if(phase==='intro'||phase==='done') {
      c.textAlign='center'; c.font='bold 14px system-ui';
      c.lineWidth=3; c.strokeStyle='#582c1d';
      c.strokeText('ここで 打つ！',mid,cy+36*scale);
      c.fillStyle='#fff'; c.fillText('ここで 打つ！',mid,cy+36*scale);
    }
  }
  // The sweet spot crosses the centre of the target before follow-through.
  const length=Math.min(h*.37,w*.37);
  const contactAngle = Math.atan2(.78,.24);
  const swing = phase==='result' ? clamp(elapsed/(2*contactTime)) : 0;
  c.save(); c.translate(mid-length*.78,cy+length*.24);
  c.rotate(-.46 + (contactAngle+.46)*2*ease(swing));
  const wood=c.createLinearGradient(-length*.068,0,length*.068,0);
  ['#643821','#ce8543','#ffe0a0','#aa6134'].forEach((k,i)=>wood.addColorStop(i/3,k));
  c.lineCap='round';
  line(c,wood,length*.073,[0,length*.06],[0,-length*.60]);
  line(c,wood,length*.134,[0,-length*.49],[0,-length*.96]);
  line(c,'#251e27',length*.076,[0,length*.07],[0,-length*.20]);
  for(let i=0;i<5;i++) line(c,'#72534b',1,[-length*.035,-length*i*.04],[length*.035,-length*(i+.5)*.04]);
  c.restore();
  const spin = seamAngle(phase,elapsed,duration,trigger,kind,reduce);
  if(phase==='pitch' && p>=.23) baseball(c,pitchPoint(p,w,h),spin);
  if(phase==='result' && kind!=='miss'){
    const point = swingPoint(elapsed,w,h,kind,dir,trigger);
    // Only grass receives a shadow. Let it fade as a home run reaches the wall.
    const shadow = kind==='hr' ? ease((point.ground/h-.36)/.045) : 1;
    baseball(c,point,spin,shadow);
  }
}
