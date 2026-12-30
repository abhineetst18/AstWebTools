// Run: node --test tests/*.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { ANCHORS, calculate, formatTsp, ingredients, steps } from '../js/banana-cake.js';

const WET_200 = { banana: 200, bananaCondition: 'wet', panType: 'round', panMaterial: 'metal', blueberries: true, blueberryG: 55, cinnamon: false, viewMode: 'combined' };
const INDEX_HTML = readFileSync(new URL('../index.html', import.meta.url), 'utf8');

test('acceptance: 200 g old/wet bananas + 50–60 g blueberries', async t => {
  const recipe = calculate(WET_200);

  await t.test('generates the initial (calculated) recipe the successful bake started from', () => {
    assert.equal(recipe.flourG, 125);
    assert.equal(recipe.sugarG, 58);
    assert.equal(recipe.butterG, 38);
    assert.equal(recipe.oilMl, 12);
    assert.equal(recipe.yogurtG, 50);
    assert.equal(recipe.milkMl, 60);
    assert.equal(formatTsp(recipe.lemonJuiceTsp), '⅝');
    assert.equal(formatTsp(recipe.bakingPowderTsp), '⅝');
    assert.equal(formatTsp(recipe.bakingSodaTsp), '¼');
    assert.equal(formatTsp(recipe.saltTsp), '¼');
    assert.equal(formatTsp(recipe.cardamomTsp), '¼');
    assert.equal(formatTsp(recipe.vaniljsockerTsp), '1¼');
  });

  await t.test('warns that banana moisture varies', () => {
    assert.match(recipe.moistureNote, /moisture varies/);
    assert.match(recipe.moistureNote, /two batches of exactly 200 g can need different amounts of flour/);
    assert.ok(recipe.warnings.some(w => /Old \/ wet bananas/.test(w)));
  });

  for (const combined of [true, false]) {
    await t.test(`includes the mandatory consistency check (${combined ? 'combined' : 'separate'} view)`, () => {
      const method = steps(recipe, WET_200, combined);
      const check = method.find(s => s.startsWith('CONSISTENCY CHECK (mandatory, before baking)'));
      assert.ok(check);
      assert.match(check, /thick and spreadable/);
      assert.match(check, /add 10 g flour, fold it in BY HAND with a spatula, reassess/);
      assert.match(check, /5–10 g steps/);
      assert.match(check, /milk 5–10 ml/);
      assert.ok(method.indexOf(check) < method.findIndex(s => s.startsWith('Bake at')), 'check happens before baking');
    });
  }

  await t.test('allows ~30 g extra flour as an observed example, without adding it', () => {
    const wet = recipe.warnings.find(w => /Old \/ wet bananas/.test(w));
    assert.match(wet, /\+30 g \(125 → 155 g flour\)/);
    assert.match(wet, /one example, not a rule/);
    const list = ingredients(recipe, WET_200);
    assert.ok(list.dry.some(i => i.startsWith('125 g flour')));
    assert.ok(list.dry.some(i => /extra flour at hand/.test(i)));
  });

  await t.test('does not treat 155 g as universal for 200 g batches', () => {
    for (const bananaCondition of ['normal', 'wet']) assert.equal(calculate({ ...WET_200, bananaCondition }).flourG, 125);
    assert.ok(!calculate({ ...WET_200, bananaCondition: 'normal' }).warnings.some(w => /155 g/.test(w)));
  });
});

test('glass cooling and doneness guidance differs from metal', () => {
  const glassOptions = { ...WET_200, bananaCondition: 'normal', blueberries: false, panMaterial: 'glass' };
  const glassMethod = steps(calculate(glassOptions), glassOptions, true);
  const glassCooling = glassMethod.find(step => step.startsWith('Cool for about 10 min in the glass pan'));
  const glassDoneness = glassMethod.find(step => step.startsWith('Keep the oven closed'));

  assert.ok(glassCooling);
  assert.match(glassCooling, /then unmould/);
  assert.match(glassCooling, /glass holds heat and keeps baking the edges and bottom/);
  assert.ok(glassDoneness);
  assert.match(glassDoneness, /judge doneness by the centre \(96–98°C or a skewer\), not by the edges/);
  assert.match(glassDoneness, /glass browns and sets the edges first while the centre lags/);

  const metalOptions = { ...glassOptions, panMaterial: 'metal' };
  const metalMethod = steps(calculate(metalOptions), metalOptions, true);
  assert.ok(metalMethod.some(step => step.startsWith('Cool 15 min in the pan')));
  assert.ok(!metalMethod.some(step => /Cool for about 10 min in the glass pan/.test(step)));
});

test('glass bake times add to numeric ranges and metal timing stays unchanged', () => {
  const cases = [
    { banana: 300, panType: 'round', metal: '35–45 min', glass: '45–60 min (includes +10–15 min for glass)' },
    { banana: 300, panType: 'loaf', metal: '45–55 min', glass: '55–70 min (includes +10–15 min for glass)' },
    { banana: 350, panType: 'round', metal: '40–50 min', glass: '50–65 min (includes +10–15 min for glass)' },
    { banana: 450, panType: 'round', metal: '40–50 min', glass: '50–65 min (includes +10–15 min for glass)' },
    { banana: 450, panType: 'loaf', metal: '50–60 min', glass: '60–75 min (includes +10–15 min for glass)' },
    { banana: 500, panType: 'loaf', metal: '50–60 min', glass: '60–75 min (includes +10–15 min for glass)' },
    { banana: 600, panType: 'round', metal: '45–55 min', glass: '55–70 min (includes +10–15 min for glass)' },
    {
      banana: 600, panType: 'loaf',
      metal: '55–65 min (extrapolated — check earlier and often)',
      glass: '65–80 min (includes +10–15 min for glass; extrapolated — check earlier and often)',
    },
  ];

  for (const { banana, panType, metal, glass } of cases) {
    for (const [panMaterial, expectedTime] of [['metal', metal], ['glass', glass]]) {
      const options = { ...WET_200, banana, panType, panMaterial, blueberries: false };
      const recipe = calculate(options);
      assert.equal(recipe.time, expectedTime, `${panMaterial} ${panType} at ${banana} g`);
      const bakeStep = steps(recipe, options, true).find(step => step.startsWith('Bake at'));
      assert.equal(bakeStep, `Bake at ${recipe.temp}°C for ${expectedTime}.`);
    }

    const metalRecipe = calculate({ ...WET_200, banana, panType, panMaterial: 'metal', blueberries: false });
    const glassRecipe = calculate({ ...WET_200, banana, panType, panMaterial: 'glass', blueberries: false });
    assert.equal(glassRecipe.temp, metalRecipe.temp - 10, `glass temperature stays unchanged at ${banana} g`);
  }
});

test('glass with blueberries adds one combined warning; metal with blueberries does not', () => {
  const glassOptions = { ...WET_200, bananaCondition: 'normal', panMaterial: 'glass', blueberries: true };
  const glassWarnings = calculate(glassOptions).warnings;
  const combinedWarnings = glassWarnings.filter(warning => /With blueberries, choose metal/.test(warning));

  assert.equal(combinedWarnings.length, 1);
  assert.match(combinedWarnings[0], /slow-heating glass and berry moisture both weaken the centre/);
  assert.match(combinedWarnings[0], /make sinking more likely/);
  assert.ok(glassWarnings.some(warning => /Glass conducts heat more slowly than metal/.test(warning)));

  const metalOptions = { ...glassOptions, panMaterial: 'metal' };
  assert.ok(!calculate(metalOptions).warnings.some(warning => /With blueberries, choose metal/.test(warning)));
});

test('blueberry method targets thicker batter and puts the remaining third on top after pouring', () => {
  const options = { ...WET_200, bananaCondition: 'normal', blueberries: true, blueberryG: 100 };

  for (const combined of [true, false]) {
    const method = steps(calculate(options), options, combined);
    const check = method.find(step => step.startsWith('CONSISTENCY CHECK (mandatory, before baking)'));
    const blueberryStep = method.find(step => step.startsWith('Pat 100 g blueberries dry'));
    const pourIndex = method.indexOf('Pour into the pan.');
    const scatterIndex = method.findIndex(step => step.startsWith('Scatter the remaining ⅓ of the blueberries'));

    assert.match(check, /Blueberries release juice while baking, so aim for the thicker end of the target/);
    assert.match(blueberryStep, /toss with 1 tbsp of the measured flour/);
    assert.match(blueberryStep, /fold about ⅔ of them in by hand at the very end/);
    assert.ok(pourIndex >= 0);
    assert.equal(scatterIndex, pourIndex + 1, 'scatter the remaining berries immediately after pouring');
    assert.match(method[scatterIndex], /over the top after pouring into the pan.*sinking into the centre/);
  }

  const noBlueberryOptions = { ...options, blueberries: false };
  const noBlueberryMethod = steps(calculate(noBlueberryOptions), noBlueberryOptions, true);
  assert.ok(!noBlueberryMethod.some(step => /Blueberries release juice while baking/.test(step)));
});

test('glass with blueberries keeps the consistency check before baking in both views', () => {
  const options = {
    ...WET_200, banana: 300, bananaCondition: 'normal', panMaterial: 'glass',
    blueberries: true, blueberryG: 100, vanillaType: 'sugar',
  };

  for (const combined of [true, false]) {
    const method = steps(calculate(options), options, combined);
    const checkIndex = method.findIndex(step => step.startsWith('CONSISTENCY CHECK (mandatory, before baking)'));
    const bakeIndex = method.findIndex(step => step.startsWith('Bake at'));

    assert.ok(checkIndex >= 0, 'consistency check keeps its required prefix');
    assert.ok(checkIndex < bakeIndex, 'consistency check precedes baking');
  }
});

test('both method variants hand-fold after flour and explain the bake/sink checks', () => {
  const options = { ...WET_200, bananaCondition: 'normal', blueberries: false };
  const recipe = calculate(options);

  for (const combined of [true, false]) {
    const method = steps(recipe, options, combined).join(' ');
    assert.match(method, /BY HAND with a spatula/);
    assert.match(method, /15–20 strokes/);
    assert.match(method, /no dry flour streaks remain/);
    assert.match(method, /Never use an electric mixer or whisk after adding flour/);
    assert.match(method, /An electric whisk is fine only for the wet stage before flour/);
    assert.match(method, /first ~2\/3 of the bake time/);
    assert.match(method, /under-baked in the centre or over-mixed/);
    assert.match(method, /96–98°C centre or a clean-ish skewer/);
  }
});

test('rounds displayed larger g/ml amounts to 5 without changing calculations or small measures', () => {
  const options = { ...WET_200, banana: 253, bananaCondition: 'normal', blueberries: false };
  const recipe = calculate(options);
  const list = ingredients(recipe, options);

  assert.equal(recipe.flourG, 178);
  assert.ok(list.dry.some(item => item.startsWith('180 g flour')));
  assert.ok(list.wet.includes('253 g ripe peeled banana'), 'echo the user-entered banana weight');

  const smallOil = ingredients(calculate({ ...WET_200, banana: 200 }), WET_200);
  assert.ok(smallOil.wet.includes('12 ml neutral oil'), 'do not 5-round quantities under 20');

  const blueberryOptions = { ...WET_200, banana: 320, blueberryG: 29 };
  const blueberryList = ingredients(calculate(blueberryOptions), blueberryOptions);
  assert.ok(blueberryList.addIns.includes('30 g blueberries'));
});

test('frozen bananas add careful method guidance without changing flour or duplicating wet warnings', () => {
  const freshOptions = { ...WET_200, banana: 450, blueberries: false, bananaCondition: 'wet', bananaState: 'fresh' };
  const frozenOptions = { ...freshOptions, bananaState: 'frozen' };
  const fresh = calculate(freshOptions);
  const frozen = calculate(frozenOptions);

  assert.equal(frozen.flourG, fresh.flourG);
  assert.equal(frozen.milkMl, fresh.milkMl);
  assert.equal(frozen.bananaState, 'frozen');
  assert.equal(frozen.warnings.filter(w => /Old \/ wet bananas/.test(w)).length, 1);
  assert.ok(!frozen.warnings.some(w => /frozen|thaw/i.test(w)), 'frozen guidance is in the method, not a duplicate warning');

  const method = steps(frozen, frozenOptions, true).join(' ');
  assert.match(method, /thaw .*purée fully to room temperature/i);
  assert.match(method, /fridge overnight/);
  assert.match(method, /sealed bag in a warm-water bath/);
  assert.match(method, /after thawing, weigh the purée and its released liquid together/i);
  assert.match(method, /include and stir all released liquid back in/);
  assert.match(method, /banana flavour and sugar/i);
  assert.match(method, /expect a wetter batter/);
  assert.match(method, /mandatory consistency check/);
  assert.match(method, /still cool, it may need a few extra minutes/);
  assert.ok(method.indexOf('Thaw the previously frozen') < method.indexOf('Use 450 g thawed banana purée'));
});

test('loaf guidance uses longer timing and warns when the estimated batch exceeds pan capacity', () => {
  const roundOptions = { ...WET_200, banana: 450, bananaCondition: 'normal', blueberries: false, panType: 'round' };
  const loafOptions = { ...roundOptions, panType: 'loaf' };
  const round = calculate(roundOptions);
  const loaf = calculate(loafOptions);

  assert.equal(loaf.temp, round.temp);
  assert.notEqual(loaf.time, round.time);
  assert.match(loaf.time, /50–60 min/);
  assert.ok(loaf.warnings.some(w => /too large for a standard 1\.5 L \(23 × 13 cm\).*Fill no more than ⅔/i.test(w)));
  assert.ok(!calculate({ ...loafOptions, banana: 320 }).warnings.some(w => /too large for a standard/.test(w)));

  const loafMethod = steps(loaf, loafOptions, true).join(' ');
  assert.match(loafMethod, /deeper and narrower/);
  assert.match(loafMethod, /above ⅔/);
  assert.match(loafMethod, /remainder as muffins or use the round pan/);
  assert.match(loafMethod, /tent loosely with foil/);
  assert.match(loafMethod, /test the center with a skewer/);
});

test('vanilla sugar is dry, uses the documented ratio, and is deducted from granulated sugar', () => {
  const sugarOptions = { ...WET_200, bananaCondition: 'normal', vanillaType: 'sugar' };
  const sugarRecipe = calculate(sugarOptions);
  const sugarList = ingredients(sugarRecipe, sugarOptions);
  const sugarMethod = steps(sugarRecipe, sugarOptions, true).join(' ');

  assert.equal(sugarRecipe.sugarG, 58);
  assert.equal(formatTsp(sugarRecipe.vaniljsockerTsp), '1¼');
  assert.ok(sugarList.dry.includes('1¼ tsp vanilla sugar'));
  assert.ok(!sugarList.wet.some(item => /vanilla sugar/.test(item)));
  assert.ok(sugarList.wet.includes('60 g sugar'), '58 g adjusted sugar is presentation-rounded to 60 g');
  assert.match(sugarMethod, /1¼ tsp vanilla sugar, 125 g flour/);

  const essenceOptions = { ...sugarOptions, vanillaType: 'essence' };
  const essenceRecipe = calculate(essenceOptions);
  const essenceList = ingredients(essenceRecipe, essenceOptions);
  assert.equal(essenceRecipe.sugarG, 63, 'essence does not reduce granulated sugar');
  assert.equal(formatTsp(essenceRecipe.vanillaEssenceTsp), '⅝', '2 tsp vanilla sugar ≈ 1 tsp essence');
  assert.ok(essenceList.wet.includes('⅝ tsp vanilla essence'));
  assert.ok(!essenceList.dry.some(item => /vanilla sugar/.test(item)));
});

test('consistency check remains before baking across banana, pan, vanilla, and view variants', () => {
  for (const bananaState of ['fresh', 'frozen']) {
    for (const bananaCondition of ['normal', 'wet']) {
      for (const panType of ['round', 'loaf']) {
        for (const vanillaType of ['essence', 'sugar']) {
          for (const viewMode of ['combined', 'separate']) {
            const options = { ...WET_200, banana: 450, blueberries: false, bananaState, bananaCondition, panType, vanillaType, viewMode };
            const method = steps(calculate(options), options, viewMode === 'combined');
            const checkIndex = method.findIndex(step => step.startsWith('CONSISTENCY CHECK (mandatory, before baking)'));
            const bakeIndex = method.findIndex(step => step.startsWith('Bake at'));
            assert.ok(checkIndex >= 0, `${bananaState}/${bananaCondition}/${panType}/${vanillaType}/${viewMode}: check exists`);
            assert.ok(checkIndex < bakeIndex, `${bananaState}/${bananaCondition}/${panType}/${vanillaType}/${viewMode}: check precedes bake`);
          }
        }
      }
    }
  }
});

test('banana and vanilla choices are accessible preset-chip groups in the banana view', () => {
  const start = INDEX_HTML.indexOf('<div id="view-banana-cake"');
  const end = INDEX_HTML.indexOf('</div><!-- /view-banana-cake -->', start);
  const view = INDEX_HTML.slice(start, end);

  assert.match(view, /role="group" aria-label="Banana state"[\s\S]*?id="banana-fresh-btn"[^>]*aria-pressed="true"[^>]*>Fresh/);
  assert.match(view, /id="banana-frozen-btn"[^>]*aria-pressed="false"[^>]*>Frozen/);
  assert.match(view, /role="group" aria-label="Vanilla type"[\s\S]*?id="vanilla-essence-btn"[^>]*aria-pressed=/);
  assert.match(view, /id="vanilla-sugar-btn"[^>]*aria-pressed=/);
});

test('anchors and interpolation stay sane across the input range', () => {
  for (const anchor of ANCHORS) assert.equal(calculate({ ...WET_200, banana: anchor.banana }).flourG, anchor.flourG);
  for (let banana = 100; banana <= 500; banana += 10) {
    const r = calculate({ ...WET_200, banana });
    for (const field of ['flourG', 'sugarG', 'butterG', 'oilMl', 'yogurtG', 'milkMl']) assert.ok(r[field] > 0, `${field} > 0 at ${banana} g`);
  }
  const small = calculate({ ...WET_200, banana: 100 });
  assert.equal(small.flourG, 63);
  assert.ok(small.belowRange && small.warnings[0].includes('200 g'));

  const maximum = calculate({ ...WET_200, banana: 900 });
  assert.equal(maximum.banana, 900);
  assert.ok(maximum.aboveRange);
  assert.ok(maximum.warnings.some(w => /Above 500 g in one pan/.test(w)));
  for (const field of ['flourG', 'sugarG', 'butterG', 'oilMl', 'yogurtG', 'milkMl']) {
    assert.ok(maximum[field] >= 0, `${field} remains nonnegative at the UI maximum`);
  }

  const invalidEnums = calculate({ ...WET_200, bananaState: 'icy', vanillaType: 'extract' });
  assert.equal(invalidEnums.bananaState, 'fresh');
  assert.equal(invalidEnums.vanillaType, 'sugar');
});

test('legacy saved UI state receives new defaults and persists both new selections', async () => {
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const previousStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const elements = new Map();
  let onReady;
  let stored = JSON.stringify({
    banana: 270, bananaCondition: 'normal', panType: 'round', panMaterial: 'metal',
    blueberries: false, blueberryG: 110, cinnamon: true, viewMode: 'combined',
  });
  const documentStub = {
    addEventListener(type, callback) { if (type === 'DOMContentLoaded') onReady = callback; },
    getElementById(id) {
      if (!elements.has(id)) {
        elements.set(id, {
          attributes: {}, listeners: {}, classList: { toggle() {} },
          addEventListener(type, callback) { this.listeners[type] = callback; },
          setAttribute(name, value) { this.attributes[name] = value; },
        });
      }
      return elements.get(id);
    },
  };
  const storageStub = {
    getItem(key) { assert.equal(key, 'mytools_bananacake_v1'); return stored; },
    setItem(key, value) { assert.equal(key, 'mytools_bananacake_v1'); stored = value; },
  };

  Object.defineProperty(globalThis, 'document', { configurable: true, writable: true, value: documentStub });
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, writable: true, value: storageStub });
  try {
    await import(`../js/banana-cake.js?legacy-state-${Date.now()}`);
    assert.equal(typeof onReady, 'function');
    onReady();
    assert.equal(elements.get('banana-fresh-btn').attributes['aria-pressed'], 'true');
    assert.equal(elements.get('banana-frozen-btn').attributes['aria-pressed'], 'false');
    assert.equal(elements.get('vanilla-sugar-btn').attributes['aria-pressed'], 'true');
    assert.equal(elements.get('vanilla-essence-btn').attributes['aria-pressed'], 'false');

    elements.get('banana-frozen-btn').listeners.click();
    elements.get('vanilla-essence-btn').listeners.click();
    const saved = JSON.parse(stored);
    assert.equal(saved.bananaState, 'frozen');
    assert.equal(saved.vanillaType, 'essence');
  } finally {
    if (previousDocument) Object.defineProperty(globalThis, 'document', previousDocument);
    else delete globalThis.document;
    if (previousStorage) Object.defineProperty(globalThis, 'localStorage', previousStorage);
    else delete globalThis.localStorage;
  }
});

test('malformed saved state falls back safely, and numeric bounds stay inclusive', async () => {
  const renderSavedState = async (stored, suffix) => {
    const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
    const previousStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    const elements = new Map();
    let onReady;
    const documentStub = {
      addEventListener(type, callback) { if (type === 'DOMContentLoaded') onReady = callback; },
      getElementById(id) {
        if (!elements.has(id)) {
          elements.set(id, {
            attributes: {}, listeners: {}, classList: { toggle() {} },
            addEventListener(type, callback) { this.listeners[type] = callback; },
            setAttribute(name, value) { this.attributes[name] = value; },
          });
        }
        return elements.get(id);
      },
    };
    const storageStub = {
      getItem(key) { assert.equal(key, 'mytools_bananacake_v1'); return stored; },
      setItem(key, value) { assert.equal(key, 'mytools_bananacake_v1'); stored = value; },
    };

    Object.defineProperty(globalThis, 'document', { configurable: true, writable: true, value: documentStub });
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, writable: true, value: storageStub });
    try {
      await import(`../js/banana-cake.js?malformed-state-${suffix}-${Date.now()}`);
      assert.equal(typeof onReady, 'function');
      onReady();
      return elements;
    } finally {
      if (previousDocument) Object.defineProperty(globalThis, 'document', previousDocument);
      else delete globalThis.document;
      if (previousStorage) Object.defineProperty(globalThis, 'localStorage', previousStorage);
      else delete globalThis.localStorage;
    }
  };

  const malformed = await renderSavedState(
    '{"panType":"square","panMaterial":"<img src=x onerror=alert(1)>",'
      + '"bananaCondition":"spoiled","bananaState":"icy","vanillaType":"extract",'
      + '"banana":1e400,"blueberryG":501}',
    'invalid',
  );
  assert.equal(malformed.get('pan-round-btn').attributes['aria-pressed'], 'true');
  assert.equal(malformed.get('pan-metal-btn').attributes['aria-pressed'], 'true');
  assert.equal(malformed.get('banana-normal-btn').attributes['aria-pressed'], 'true');
  assert.equal(malformed.get('banana-fresh-btn').attributes['aria-pressed'], 'true');
  assert.equal(malformed.get('vanilla-sugar-btn').attributes['aria-pressed'], 'true');
  assert.equal(malformed.get('banana-weight-input').value, 320);
  assert.equal(malformed.get('blueberry-weight-input').value, 110);
  assert.doesNotMatch(malformed.get('banana-recipe-output').innerHTML, /<img src=x onerror=alert\(1\)>/);

  const boundaries = await renderSavedState(
    JSON.stringify({ banana: 100, blueberryG: 500 }),
    'boundary',
  );
  assert.equal(boundaries.get('banana-weight-input').value, 100);
  assert.equal(boundaries.get('blueberry-weight-input').value, 500);
});
