import test from 'node:test';
import assert from 'node:assert/strict';
import { stadium, drawAtBat } from '../js/diamond.js';

// Record the actual canvas calls rather than just sampling the trajectory helpers.
function recordingContext() {
  const finite = (...args) => assert.ok(args.every(Number.isFinite), 'invalid canvas coordinate');
  const c = {
    depth: 0, circles: [], shadows: 0,
    save() { this.depth++; },
    restore() { assert.ok(this.depth > 0); this.depth--; },
    clip() { assert.ok(this.depth > 0, 'clip must be scoped'); },
    drawImage(image,...args) { assert.ok(image.width && image.height); finite(...args); },
    createLinearGradient(...args) { finite(...args); return {addColorStop() {}}; },
    createRadialGradient(...args) {
      finite(...args);
      assert.ok(args[2] >= 0 && args[5] >= 0);
      return {addColorStop() {}};
    },
    ellipse(x,y,a,b,...args) {
      finite(x,y,a,b,...args);
      assert.ok(a >= 0 && b >= 0);
      if (!this.depth && a === b) this.circles.push({x,y,r:a});
      // In result frames the only untransformed, flattened ellipse is the shadow.
      if (!this.depth && a>b) this.shadows++;
    },
    fillText: (_,x,y) => finite(x,y), strokeText: (_,x,y) => finite(x,y),
    beginPath() {}, closePath() {}, stroke() {}, fill() {},
    moveTo: finite, lineTo: finite, fillRect: finite, arc: finite,
    translate: finite, scale: finite,
    rotate(a) { finite(a); this.rotation = a; },
  };
  return c;
}

for (const [w,h] of [[340,460], [420,200]]) {
  test('batting canvas draws a pitch, a hit and a home run at '+w+'x'+h, t => {
    const sky = recordingContext(), c = recordingContext();
    const original = globalThis.document;
    t.after(() => {
      if (original === undefined) delete globalThis.document;
      else globalThis.document = original;
    });
    globalThis.document = { createElement: () => ({ getContext: () => sky }) };
    const field = stadium(w,h,2);
    assert.deepEqual([field.width,field.height,sky.depth],[w*2,h*2,0]);
    function draw(phase,elapsed,kind,reduce=false) {
      c.circles.length = 0;
      c.shadows = 0;
      drawAtBat(c,field,w,h,phase,elapsed,1.5,kind,.7,reduce);
      assert.equal(c.depth,0, 'unbalanced drawing state');
      return c.circles.at(-1);
    }
    draw('intro',0);
    const release = draw('pitch',.42), contact = draw('pitch',1.5);
    assert.ok(release.y < contact.y && release.r < contact.r);
    assert.ok(Math.abs(contact.x-w/2)<.01 && Math.abs(contact.y-h*.79)<.01);
    const incoming = c.rotation;
    draw('result',0,'hr');
    assert.equal(c.rotation,incoming);
    draw('result',.1,'hr');
    const impact = c.rotation;
    draw('result',.15,'hr');
    assert.ok(impact>incoming && c.rotation<impact);
    draw('result',.15,'hr',true);
    assert.equal(c.rotation,0,'reduced motion keeps seams still');
    const hit = draw('result',.6,'hit'), homer = draw('result',.6,'hr');
    assert.ok(homer.y < hit.y && hit.y < contact.y);
    assert.ok(hit.x > contact.x && hit.r < contact.r);
    assert.equal(c.shadows,1);
    const arrival = draw('result',1.2,'hr',true);
    assert.ok(arrival.r < homer.r && arrival.y+arrival.r < h*.30);
    assert.equal(c.shadows,0,'no floating shadow once the ball clears the wall');
    draw('result',1.2,'hit');
    assert.equal(c.shadows,1,'retain the contact shadow on the grass');
    assert.equal(draw('result',.6,'miss'),undefined);
    draw('done',0);
  });
}
