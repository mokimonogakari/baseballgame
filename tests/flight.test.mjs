import test from 'node:test';
import assert from 'node:assert/strict';
import { pitchPoint, hitPoint, swingPoint, seamAngle } from '../js/diamond.js';
import { pathIndexAt } from '../js/fielding.js';

test('seams keep turning across the swing, reverse on contact and stop on arrival', () => {
  for (const trigger of [.91,1,1.07]) {
    const spin = (t,kind='hit') => seamAngle('result',t,1.3,trigger,kind,false);
    const last = seamAngle('pitch',trigger*1.5,1.5,trigger,'hit',false);
    assert.ok(Math.abs(last-spin(0)) < 1e-9);
    assert.ok(spin(.09)<spin(.1) && spin(.1)>spin(.11));
    assert.ok(Math.abs(spin(.1+1e-8)-spin(.1-1e-8)) < 1e-6);
    assert.ok(spin(.4,'hr') < spin(.4));
    assert.equal(spin(1.2),spin(1.3));
    assert.equal(seamAngle('result',.2,1,trigger,'hr',true),0);
  }
  assert.ok(Number.isFinite(seamAngle('pitch',.2,0,NaN,'hit',false)));
});

test('home runs descend into the stands while singles land on the grass', () => {
  for (const [w,h] of [[320,180],[360,380],[1190,435]]) {
    for (const dir of [-1,0,1]) {
      const hr = t => hitPoint(t,w,h,'hr',dir);
      assert.deepEqual(hr(0),hitPoint(0,w,h,'hit',dir));
      const single = hitPoint(1,w,h,'hit',dir);
      assert.ok(single.y >= .34*h && single.y === single.ground);
      const end = hr(1);
      assert.ok(end.y > hr(.9).y, 'ball is descending');
      assert.ok(end.y - end.r >= .18*h && end.y + end.r < .30*h,
        'the entire ball clears the yellow line and lands in the stands');
      assert.deepEqual(hr(1.2),end);
      for (let i=0; i<=100; i++) {
        const {x,y,r,ground} = hr(i/100);
        assert.ok(r>0 && x>=r && x+r<=w && y>=r && y<=ground && y+r<=h);
      }
    }
  }
});

test('select the right interval before and after a shortened or duplicate landing step',()=>{
  const samples=[0,.05,.10,.11,.11,.16,.21].map(t=>({t}));
  for (const [t,i] of [[-.2,0],[.104,2],[.11,4],[.132,4],[.16,5],[.61,6]]) {
    assert.equal(pathIndexAt(samples,t),i);
  }
});

for(const [w,h] of [[360,380],[324,207],[1190,435]]) {
  test('release, contact and hit trajectories at '+w+' x '+h,()=>{
    const plate=pitchPoint(1,w,h);
    assert.ok(Math.abs(plate.y-h*.79)<1e-6 && Math.abs(plate.x-w/2)<1e-6);
    assert.ok(pitchPoint(.23,w,h).r < plate.r);
    for (const offset of [-.23,-.11,0,.11,.18,.23]) {
      const trigger = 1 + offset/1.4;
      const before = pitchPoint(trigger,w,h);
      assert.ok(before.y + before.r < h && before.y > before.r);
      const at = t => swingPoint(t,w,h,'hit',offset/.23,trigger);
      assert.deepEqual(at(0),before);
      assert.deepEqual(at(.10),hitPoint(0,w,h,'hit',offset/.23));
    }
    for (const dir of [-1,0,1]) {
      const pos=t=>hitPoint(t,w,h,'hit',dir);
      assert.ok(Math.abs(pos(0).y-plate.y)<1e-6);
      assert.ok(Math.abs(pos(0).r-plate.r)<1e-6);
      assert.equal(pos(1).ground,pos(1).y);
      assert.ok(pos(.5).y>hitPoint(.5,w,h,'hr',dir).y);
      for(let i=0;i<=100;i++){
        const p=pos(i/100);
        assert.ok(p.r>0 && p.y<=p.ground && p.x>=0 && p.x<=w);
      }
    }
  });
}
