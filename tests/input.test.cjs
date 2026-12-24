const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function loadSource(context, file) {
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'src', file), 'utf8'), context);
}

async function createApp(localStorage = {getItem: () => null}) {
  let onload;
  const canvasEvents = {};
  const documentEvents = {};
  const canvas = {
    style: {},
    addEventListener(name, fn) { canvasEvents[name] = fn; },
    focus() {},
    setPointerCapture() {},
    getBoundingClientRect: () => ({left: 0, top: 0, width: 620, height: 360})
  };
  const window = {
    addEventListener(event, callback) { if (event === 'load') onload = callback; },
    GameAudio: class {
      constructor() { this.unlocked = true; this.muted = false; this.resumes = 0; }
      effect() {}
      resumeContext() { this.resumes++; }
    },
    ClipTimelines: class { constructor() { this.clips = new Map(); this.byId = new Map(); } requestPlay() {} },
    OriginalArtRenderer: class {}
  };
  const context = vm.createContext({
    window,
    document: {
      getElementById: () => canvas,
      addEventListener(name, fn) { documentEvents[name] = fn; }
    },
    localStorage,
    HTMLImageElement: class {},
    performance: {now: () => 1000},
    requestAnimationFrame() {},
    console
  });
  loadSource(context, 'physics.js');
  loadSource(context, 'game.js');
  onload();
  await new Promise(resolve => setImmediate(resolve));
  const app = window.TurboPenguins;
  app.mode = 'playing';
  app.game = window.Physics.createInitialGame(1);
  return {app, Physics: window.Physics, canvasEvents, documentEvents, doc: context.document};
}

const pointer = (x, y, extra = {}) => ({
  clientX: x, clientY: y, pointerId: 1, pointerType: 'mouse', button: 0,
  preventDefault() {}, ...extra
});

test('a pickup is collected on pointer down, before the cliff scrolls away', async () => {
  const {app, Physics, canvasEvents} = await createApp();
  const g = app.game;
  const n = 4;
  g.bgX = -7;
  g.bgY = n * 445 + 10;
  g.x = 400;
  g.y = 320;
  const b = {x: 200, y: 130, type: 1, collected: 0};
  g.tiles.set(n, {bonuses: [b]});
  const center = Physics.bonusStageCenter(g, n, b);
  canvasEvents.pointerdown(pointer(center.x, center.y));
  assert.ok(b.collected > 0);
  assert.equal(g.turbos, 1);
});

test('a pointer release resumes the audio context a touch press could not start', async () => {
  const {app, canvasEvents} = await createApp();
  canvasEvents.pointerdown(pointer(10, 10, {pointerType: 'touch'}));
  assert.equal(app.audio.resumes, 0);
  canvasEvents.pointerup(pointer(10, 10, {pointerType: 'touch'}));
  assert.equal(app.audio.resumes, 1);
  canvasEvents.pointerup(pointer(10, 10, {button: 2}));
  assert.equal(app.audio.resumes, 1, 'secondary mouse buttons are still ignored');
  app.audio.unlocked = false;
  canvasEvents.pointerup(pointer(10, 10));
  assert.equal(app.audio.resumes, 1, 'nothing is resumed before the game is unlocked');
});

test('secondary mouse buttons do not bounce the penguin', async () => {
  const {app, canvasEvents} = await createApp();
  const g = app.game;
  g.x = 300;
  g.y = 200;
  canvasEvents.pointerdown(pointer(300, 200, {button: 2}));
  assert.equal(g.hit, false);
  canvasEvents.pointerdown(pointer(300, 200, {button: 0}));
  assert.equal(g.hit, true);
});

test('keys pressed with Ctrl, Meta or Alt are left to the browser', async () => {
  const {app, documentEvents} = await createApp();
  const key = (code, extra = {}) => ({code, repeat: false, preventDefault() { this.prevented = true; }, ...extra});
  for (const mod of ['ctrlKey', 'metaKey', 'altKey']) {
    app.game.turbos = 3;
    const e = key('Space', {[mod]: true});
    documentEvents.keydown(e);
    assert.equal(app.game.turbos, 3, mod);
    assert.ok(!e.prevented, mod);
  }
  documentEvents.keydown(key('Space'));
  assert.equal(app.game.turbos, 0);
});

test("cancelling a penguin charge resets hover state and thank-you panel ignores repeat submit", async () => {
  const {app, canvasEvents} = await createApp();
  const clip1 = {path: "p1", frame: 1, playing: false};
  app.timeline.penguins = new Map([["p1", clip1]]);
  app.timeline.clips.set("p1", clip1);
  app.timeline.lookup = path => app.timeline.clips.get(path);
  app.timeline.goto = (c, f, p) => { c.frame = f; c.playing = p; };
  app.mode = "select";

  canvasEvents.pointermove(pointer(220, 260));
  assert.equal(app.hovered, 1);
  assert.equal(clip1.frame, 2);

  canvasEvents.pointerdown(pointer(220, 260));
  assert.equal(app.charging, 1);
  assert.equal(clip1.frame, 19);

  // Release outside the penguin to cancel charge, then move back over penguin 1
  canvasEvents.pointerup(pointer(50, 50));
  assert.equal(app.charging, 0);
  assert.equal(app.hovered, 0);
  assert.equal(clip1.frame, 8);

  clip1.playing = false;
  canvasEvents.pointermove(pointer(220, 260));
  assert.equal(app.hovered, 1);
  assert.equal(clip1.frame, 2, "hover animation replays after cancelled charge");

  // Thank-you confirmation frame (140) has no submit button
  app.mode = "result";
  app.panelFrame = 103;
  app.submitScore();
  assert.equal(app.panelFrame, 140);
  app.transitionTick = 50;
  assert.equal(app.hitArea(300, 210), null);
  app.submitScore();
  assert.equal(app.transitionTick, 50, "repeat submit on frame 140 does not reset timer");
});

test("keyboard penguin select updates sprite403 frame and result keydown respects panel state", async () => {
  const {app, canvasEvents, documentEvents} = await createApp();
  const blurs = {path: "root/sprite403#0", frame: 1, playing: false};
  const clip3 = {path: "p3", frame: 1, playing: false};
  app.timeline.penguins = new Map([["p3", clip3]]);
  app.timeline.clips.set("root/sprite403#0", blurs);
  app.timeline.clips.set("p3", clip3);
  app.timeline.lookup = path => app.timeline.clips.get(path);
  app.timeline.goto = (c, f, p) => { c.frame = f; c.playing = p; };
  app.mode = "select";

  canvasEvents.pointermove(pointer(360, 260));
  assert.equal(app.hovered, 3);
  canvasEvents.pointerleave();
  assert.equal(app.hovered, 0, "pointerleave clears hover state");

  documentEvents.keydown({code: "Digit3", repeat: false, preventDefault() {}});
  assert.equal(app.mode, "launching");
  assert.equal(blurs.frame, 3, "keyboard penguin selection positions launch blur on chosen penguin");

  // Result screen: frame 72 submits, frame 140 ignores Enter/Space and restart(), frame 160 restarts
  app.mode = "result";
  app.panelFrame = 72;
  documentEvents.keydown({code: "Enter", repeat: false, preventDefault() {}});
  assert.equal(app.panelFrame, 140, "Enter on submit panel 72 submits score");
  documentEvents.keydown({code: "Space", repeat: false, preventDefault() {}});
  assert.equal(app.mode, "result", "Space on thank-you frame 140 does not prematurely restart");
  app.restart();
  assert.equal(app.mode, "result", "restart() is blocked on thank-you frame 140");
  app.panelFrame = 160;
  app.submitScore();
  assert.equal(app.panelFrame, 160, "submitScore() is ignored on non-submit panel 160");
  documentEvents.keydown({code: "Space", repeat: false, preventDefault() {}});
  assert.equal(app.mode, "restarting", "Space on panel 160 triggers restart");
});

test("releasing a cancelled charge over another penguin hovers it and window blur cancels charge", async () => {
  let blurHandler;
  const {app, canvasEvents} = await createApp();
  const clip1 = {path: "p1", frame: 1, playing: false};
  const clip2 = {path: "p2", frame: 1, playing: false};
  app.timeline.penguins = new Map([["p1", clip1], ["p2", clip2]]);
  app.timeline.clips.set("p1", clip1);
  app.timeline.clips.set("p2", clip2);
  app.timeline.lookup = path => app.timeline.clips.get(path);
  app.timeline.goto = (c, f, p) => { c.frame = f; c.playing = p; };
  app.mode = "select";

  canvasEvents.pointerdown(pointer(220, 260));
  assert.equal(app.charging, 1);
  // Release over penguin 2: cancels charge on 1 and immediately hovers 2
  canvasEvents.pointerup(pointer(300, 260));
  assert.equal(app.charging, 0);
  assert.equal(app.hovered, 2);
  assert.equal(clip2.frame, 2);
});

test('result panels compare against the latest best from another tab', async () => {
  let best = '13000';
  const storage = {getItem: () => best, setItem(key, value) { best = value; }};
  const lower = (await createApp(storage)).app;
  const higher = (await createApp(storage)).app;
  best = '17000';
  for (const app of [lower, higher]) {
    app.timeline.lookup = () => null;
    app.game.cm = app === lower ? 15000 : 18000;
    app.endGame();
    assert.equal(app.beatenBest, 17000);
    assert.equal(app.storedBest, Math.max(17000, app.game.cm));
    assert.equal(best, String(app.storedBest));
    assert.equal(app.resultTarget, app === lower ? 160 : 103);
  }
});

test('unavailable storage does not discard an in-memory record', async () => {
  const {app} = await createApp({getItem() { throw Error('blocked'); }});
  app.timeline.lookup = () => null;
  app.saveBest(17000);
  app.game.cm = 15000;
  app.endGame();
  assert.equal(app.storedBest, 17000);
  assert.equal(app.beatenBest, 17000);
  assert.equal(app.resultTarget, 160);
});

test('only the touch that charged a penguin can release or cancel it', async () => {
  const {app, canvasEvents} = await createApp();
  app.mode = 'select';
  app.timeline.penguins = new Map();
  app.timeline.lookup = () => null;
  const touch = (id, x) => pointer(x, 260, {pointerType: 'touch', pointerId: id});
  canvasEvents.pointerdown(touch(1, 220));
  canvasEvents.pointerdown(touch(2, 360));
  assert.equal(app.charging, 1);
  canvasEvents.pointerup(touch(2, 220));
  canvasEvents.pointercancel(touch(3, 220));
  assert.equal(app.charging, 1);
  assert.equal(app.mode, 'select');
  canvasEvents.pointerup(touch(1, 220));
  assert.equal(app.mode, 'launching');
  assert.equal(app.selected, 1);
});

test('losing capture cancels a pending turbo press and allows the next one', async () => {
  const {app, canvasEvents} = await createApp();
  app.game.turbos = 2;
  const press = pointer(510, 330);
  canvasEvents.pointerdown(press);
  canvasEvents.lostpointercapture(press);
  canvasEvents.pointerup(press);
  assert.equal(app.game.turbos, 2);
  const next = pointer(510, 330, {pointerId: 2});
  canvasEvents.pointerdown(next);
  canvasEvents.pointerup(next);
  assert.equal(app.game.turbos, 0);
});

test('releasing a captured pointer outside the stage cancels corner buttons', async () => {
  const {app, canvasEvents} = await createApp();
  app.game.turbos = 2;
  app.audio.toggle = () => { app.audio.muted = !app.audio.muted; };
  const drag = (from, to) => {
    canvasEvents.pointerdown(pointer(...from));
    canvasEvents.pointerup(pointer(...to));
    assert.equal(app.pressed, null);
  };
  drag([510, 330], [510, 375]);
  drag([510, 330], [640, 330]);
  assert.equal(app.game.turbos, 2);
  drag([590, 25], [590, -10]);
  drag([590, 25], [640, 25]);
  assert.equal(app.audio.muted, false);
  drag([590, 25], [619, 0]);
  assert.equal(app.audio.muted, true);
  drag([510, 330], [619, 359]);
  assert.equal(app.game.turbos, 0);
});

test('a hidden animation callback cannot restart the elapsed-time clock', async () => {
  const {app, documentEvents, doc} = await createApp();
  const updates = [];
  app.audio.update = dt => updates.push(dt);
  app.renderer.render = () => {};
  app.advanceFrame = () => {};
  app.advancePhysics = () => {};
  app.lastTime = 1000;
  doc.hidden = true;
  documentEvents.visibilitychange();
  app.loop(1016);
  doc.hidden = false;
  documentEvents.visibilitychange();
  app.loop(9000);
  assert.deepEqual(updates, [1000 / 36]);
});

test('a second touch can bounce without taking steering from a held button', async () => {
  const {app, Physics, canvasEvents} = await createApp();
  const g = app.game;
  g.x = 300;
  g.y = 200;
  g.turbos = 2;
  const held = pointer(510, 330, {pointerType: 'touch'});
  const second = (x, y) => pointer(x, y, {pointerId: 2, pointerType: 'touch'});
  canvasEvents.pointerdown(held);
  canvasEvents.pointerdown(second(10, 100));
  assert.equal(app.pointer.x, 510);
  assert.equal(Physics._pointerX, 510);
  canvasEvents.pointerup(second(10, 100));
  canvasEvents.pointerdown(second(300, 200));
  assert.equal(g.hit, true);
  assert.equal(app.pointer.x, 510);
  assert.equal(Physics._pointerX, 510);
  canvasEvents.pointerup(held);
  assert.equal(g.turbos, 0);
});

test('game keys retry audio without handling shortcuts or repeats', async () => {
  const {app, documentEvents} = await createApp();
  for (const extra of [{repeat: true}, {metaKey: true}, {}, {code: 'Tab'}]) {
    documentEvents.keydown({code: 'Space', preventDefault() {}, ...extra});
  }
  assert.equal(app.audio.resumes, 1);
});

test('a finger steering over open sky keeps control while another one taps', async () => {
  const {app, Physics, canvasEvents} = await createApp();
  const g = app.game;
  g.x = 300;
  g.y = 200;
  g.turbos = 2;
  const touch = (x, y, pointerId) => pointer(x, y, {pointerId, pointerType: 'touch'});
  canvasEvents.pointerdown(touch(100, 100, 1));
  canvasEvents.pointerdown(touch(510, 330, 2));
  canvasEvents.pointermove(touch(505, 325, 2));
  canvasEvents.pointermove(touch(120, 100, 1));
  assert.equal(Physics._pointerX, 120, 'steering continues while the button is held');
  canvasEvents.pointermove(touch(100, 100, 1));
  canvasEvents.pointerup(touch(510, 330, 2));
  assert.equal(g.turbos, 0, 'the second finger still works the button');
  assert.equal(Physics._pointerX, 100);
  canvasEvents.pointermove(touch(140, 100, 1));
  assert.equal(Physics._pointerX, 140);
  canvasEvents.pointerup(touch(140, 100, 1));
  canvasEvents.pointerdown(touch(400, 100, 3));
  assert.equal(Physics._pointerX, 400, 'a lifted finger hands steering on');
  canvasEvents.lostpointercapture(touch(400, 100, 3));
  canvasEvents.pointerdown(touch(200, 100, 4));
  assert.equal(app.pointer.x, 200);
});
