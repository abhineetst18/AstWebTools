/** Banana cake formulation and live recipe generator. */

const STATE_KEY = 'mytools_bananacake_v1';
const DEFAULTS = {
  banana: 320,
  bananaCondition: 'normal',
  bananaState: 'fresh',
  panType: 'round',
  panMaterial: 'metal',
  vanillaType: 'sugar',
  blueberries: false,
  blueberryG: 110,
  cinnamon: true,
  viewMode: 'combined',
};
const STATE_ENUMS = {
  panType: ['round', 'loaf'],
  panMaterial: ['metal', 'glass'],
  bananaCondition: ['normal', 'wet'],
  bananaState: ['fresh', 'frozen'],
  vanillaType: ['essence', 'sugar'],
};
const NUMBER_RANGES = {
  banana: { min: 100, max: 900 },
  blueberryG: { min: 0, max: 500 },
};

// Approximate standard loaf-pan inner capacity and safe fill limit.
const STANDARD_LOAF_PAN = { capacityMl: 1500, dimensionsCm: '23 × 13 cm', maxFillRatio: 2 / 3 };
const DISPLAY_ROUND_THRESHOLD = 20;
// 2 tsp Swedish vanilla sugar (vaniljsocker) is treated as about 1 tsp vanilla essence.
const VANILLA_SUGAR_TSP_PER_ESSENCE_TSP = 2;
// Approximate granulated-sugar weight to remove for each teaspoon of vanilla sugar.
const VANILLA_SUGAR_G_PER_TSP = 4;
const ESTIMATED_MINOR_INGREDIENT_MASS_G = 20;

// Calculated (pre-calibration) quantities of tested bakes; the batter consistency check sets the final flour.
const ANCHORS = [
  { banana: 200, flourG: 125, sugarG: 63, butterG: 38, oilMl: 12, yogurtG: 50, milkMl: 60,
    bakingPowderTsp: 0.625, bakingSodaTsp: 0.25, saltTsp: 0.25, cardamomTsp: 0.25,
    cinnamonTsp: 0.25, lemonJuiceTsp: 0.625 },
  { banana: 270, flourG: 195, sugarG: 75, butterG: 50, oilMl: 7, yogurtG: 55, milkMl: 40,
    bakingPowderTsp: 1, bakingSodaTsp: 0.5, saltTsp: 0.5, cardamomTsp: 0.5,
    cinnamonTsp: 0.375, lemonJuiceTsp: 0.75 },
  { banana: 320, flourG: 200, sugarG: 100, butterG: 60, oilMl: 20, yogurtG: 80, milkMl: 100,
    bakingPowderTsp: 1, bakingSodaTsp: 0.5, saltTsp: 0.5, cardamomTsp: 0.5,
    cinnamonTsp: 0.5, lemonJuiceTsp: 1 },
  { banana: 450, flourG: 320, sugarG: 125, butterG: 85, oilMl: 12, yogurtG: 90, milkMl: 65,
    bakingPowderTsp: 1.5, bakingSodaTsp: 0.75, saltTsp: 0.625, cardamomTsp: 0.75,
    cinnamonTsp: 0.5, lemonJuiceTsp: 1.25 },
];

const MIN_TESTED = ANCHORS[0].banana;
const MAX_TESTED = ANCHORS[ANCHORS.length - 1].banana;

let S = { ...DEFAULTS };

function $(id) { return document.getElementById(id); }

function loadState() {
  try {
    const saved = JSON.parse(localStorage.getItem(STATE_KEY));
    if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
      S = { ...DEFAULTS, ...saved };
      for (const [key, values] of Object.entries(STATE_ENUMS)) {
        if (!values.includes(S[key])) S[key] = DEFAULTS[key];
      }
      for (const [key, range] of Object.entries(NUMBER_RANGES)) {
        const value = S[key];
        if (typeof value !== 'number' || !Number.isFinite(value)
          || value < range.min || value > range.max) {
          S[key] = DEFAULTS[key];
        }
      }
    }
  } catch (_) {}
}

function saveState() {
  localStorage.setItem(STATE_KEY, JSON.stringify(S));
}

function roundEighth(value) { return Math.round(value * 8) / 8; }

function formatTsp(value) {
  const rounded = roundEighth(value);
  const whole = Math.floor(rounded);
  const fraction = rounded - whole;
  const fractions = { 0.125: '⅛', 0.25: '¼', 0.375: '⅜', 0.5: '½', 0.625: '⅝', 0.75: '¾', 0.875: '⅞' };
  return `${whole || ''}${fractions[fraction] || ''}` || '0';
}

function formatQuantity(value) {
  const amount = Number(value);
  const rounded = Math.abs(amount) >= DISPLAY_ROUND_THRESHOLD
    ? Math.round(amount / 5) * 5
    : Math.round(amount);
  return String(rounded);
}

function interpolate(B) {
  const belowRange = B < MIN_TESTED;
  const aboveRange = B > MAX_TESTED;
  let value;
  if (belowRange) {
    // Linear extrapolation below the smallest bake drives milk/oil negative; scale it instead.
    value = field => ANCHORS[0][field] * (B / MIN_TESTED);
  } else {
    const i = Math.max(0, ANCHORS.findIndex(a => B <= a.banana) - 1);
    const [low, high] = aboveRange ? ANCHORS.slice(-2) : [ANCHORS[i], ANCHORS[i + 1]];
    const ratio = (B - low.banana) / (high.banana - low.banana);
    value = field => low[field] + (high[field] - low[field]) * ratio;
  }
  return {
    banana: B,
    flourG: value('flourG'), sugarG: value('sugarG'), butterG: value('butterG'),
    oilMl: value('oilMl'), yogurtG: value('yogurtG'), milkMl: value('milkMl'),
    bakingPowderTsp: value('bakingPowderTsp'), bakingSodaTsp: value('bakingSodaTsp'),
    saltTsp: value('saltTsp'), cardamomTsp: value('cardamomTsp'),
    cinnamonTsp: value('cinnamonTsp'), lemonJuiceTsp: value('lemonJuiceTsp'),
    vaniljsockerTsp: value('sugarG') * 0.02,
    belowRange,
    aboveRange,
  };
}

function estimateBatterVolumeMl(recipe, options) {
  // Rough 1 g/ml estimate; the extra 20 g covers small spoon-measured ingredients.
  const vanillaSugarG = recipe.vanillaType === 'sugar'
    ? recipe.vaniljsockerTsp * VANILLA_SUGAR_G_PER_TSP : 0;
  const addInsG = options.blueberries ? (Number(options.blueberryG) || 0) : 0;
  return Math.round(
    recipe.banana + recipe.flourG + recipe.sugarG + vanillaSugarG + recipe.butterG
    + recipe.oilMl + recipe.yogurtG + recipe.milkMl + addInsG + ESTIMATED_MINOR_INGREDIENT_MASS_G,
  );
}

function calculate(options = S) {
  const B = Number(options.banana);
  const raw = interpolate(B);
  const bananaState = options.bananaState === 'frozen' ? 'frozen' : 'fresh';
  const vanillaType = options.vanillaType === 'essence' ? 'essence' : 'sugar';
  const vaniljsockerTsp = roundEighth(raw.vaniljsockerTsp);
  const vanillaEssenceTsp = roundEighth(vaniljsockerTsp / VANILLA_SUGAR_TSP_PER_ESSENCE_TSP);
  const vanillaSugarDeductionG = vanillaType === 'sugar'
    ? vaniljsockerTsp * VANILLA_SUGAR_G_PER_TSP : 0;
  const recipe = {
    ...raw,
    flourG: Math.round(Math.max(0, raw.flourG)),
    sugarG: Math.round(Math.max(0, raw.sugarG - vanillaSugarDeductionG)),
    butterG: Math.round(Math.max(0, raw.butterG)),
    oilMl: Math.round(Math.max(0, raw.oilMl)), yogurtG: Math.round(Math.max(0, raw.yogurtG)), milkMl: Math.round(Math.max(0, raw.milkMl)),
    bakingPowderTsp: roundEighth(raw.bakingPowderTsp), bakingSodaTsp: roundEighth(raw.bakingSodaTsp),
    saltTsp: roundEighth(raw.saltTsp), cardamomTsp: roundEighth(raw.cardamomTsp),
    cinnamonTsp: roundEighth(raw.cinnamonTsp), lemonJuiceTsp: roundEighth(raw.lemonJuiceTsp),
    vaniljsockerTsp, vanillaEssenceTsp, vanillaType, bananaState,
  };
  const warnings = [];
  if (recipe.belowRange) warnings.push(`Below the smallest tested batch (${MIN_TESTED} g) — quantities are scaled down proportionally; watch batter consistency closely.`);
  if (recipe.aboveRange && B <= 500) warnings.push(`Above the largest single-pan tested amount (${MAX_TESTED} g) — extrapolated; check doneness carefully.`);
  if (B > 500) {
    const panA = Math.round(B * 0.625);
    warnings.push(`Above 500 g in one pan is untested. Consider splitting across two pans instead — e.g. a round cake pan + a loaf pan — the way 720 g was successfully split as 450 g + 270 g. Suggested split: e.g. ${panA} g in the round pan + ${B - panA} g in the loaf pan.`);
  }
  const estimatedBatterMl = estimateBatterVolumeMl(recipe, options);
  const loafFillLimitMl = STANDARD_LOAF_PAN.capacityMl * STANDARD_LOAF_PAN.maxFillRatio;
  if (options.panType === 'loaf' && estimatedBatterMl > loafFillLimitMl) {
    warnings.push(`This batch is likely too large for a standard 1.5 L (${STANDARD_LOAF_PAN.dimensionsCm}) loaf pan. Fill no more than ⅔ (about ${formatQuantity(loafFillLimitMl)} ml); bake the remainder as muffins or use the round pan.`);
  }
  if (options.panMaterial === 'glass') warnings.push('Glass conducts heat more slowly than metal. A wide glass dish caused a collapsed, wet-centered cake in testing at high banana weights. Prefer metal; if using glass, expect a longer bake and check the center closely.');
  if (options.panMaterial === 'glass' && options.blueberries) warnings.push('With blueberries, choose metal if available: slow-heating glass and berry moisture both weaken the centre and make sinking more likely.');
  if (options.bananaCondition === 'wet') warnings.push('Old / wet bananas: they release free liquid after peeling and mashing, so the batter will likely need extra flour. The calculated flour is deliberately NOT increased — add flour only at the consistency check, in small steps, until the batter is right. Observed once: a 200 g batch of old, wet bananas needed +30 g (125 → 155 g flour). That is one example, not a rule for every batch.');
  const moistureNote = `Banana moisture varies with ripeness, water content and how much liquid is released after mashing — two batches of exactly ${B} g can need different amounts of flour. The ${formatQuantity(recipe.flourG)} g flour is a conservative starting amount; the consistency check before baking decides the final amount.`;

  let temp = B <= 350 ? 170 : 175;
  if (options.panMaterial === 'glass') temp -= 10;
  let timeRange;
  let extrapolated = false;
  if (options.panType === 'round') timeRange = B < 350 ? [35, 45] : B <= 500 ? [40, 50] : [45, 55];
  else if (B < 350) timeRange = [45, 55];
  else if (B <= 500) timeRange = [50, 60];
  else {
    timeRange = [55, 65];
    extrapolated = true;
  }
  const extrapolatedText = extrapolated ? 'extrapolated — check earlier and often' : '';
  const time = options.panMaterial === 'glass'
    ? `${timeRange[0] + 10}–${timeRange[1] + 15} min (includes +10–15 min for glass${extrapolatedText ? `; ${extrapolatedText}` : ''})`
    : `${timeRange[0]}–${timeRange[1]} min${extrapolatedText ? ` (${extrapolatedText})` : ''}`;
  return { ...recipe, warnings, moistureNote, temp, time, panType: options.panType, panMaterial: options.panMaterial };
}

function checkpointStep(options = {}) {
  return 'CONSISTENCY CHECK (mandatory, before baking): target is thick and spreadable — it falls slowly from the spatula, holds its shape briefly when deposited, is not watery or runny like pancake batter, and is not so stiff it won\'t spread. '
    + 'Too runny → add 10 g flour, fold it in BY HAND with a spatula, reassess; repeat if needed, continuing in 5–10 g steps. '
    + 'Too thick → add milk 5–10 ml at a time and stop as soon as it spreads. '
    + 'Reassess after every addition and avoid over-correcting in either direction. The final batter matters more than the calculated flour.'
    + (options.blueberries ? ' Blueberries release juice while baking, so aim for the thicker end of the target.' : '');
}

function ingredients(recipe, options) {
  const vanillaType = recipe.vanillaType || options.vanillaType || 'sugar';
  const vanillaSugar = `${formatTsp(recipe.vaniljsockerTsp)} tsp vanilla sugar`;
  const vanillaEssence = `${formatTsp(recipe.vanillaEssenceTsp)} tsp vanilla essence`;
  const wet = [
    `${recipe.banana} g ripe peeled banana`, `${formatQuantity(recipe.sugarG)} g sugar`,
    ...(vanillaType === 'essence' ? [vanillaEssence] : []),
    `${formatQuantity(recipe.butterG)} g melted, cooled butter`, `${formatQuantity(recipe.oilMl)} ml neutral oil`,
    `${formatQuantity(recipe.yogurtG)} g plain yogurt`, `${formatQuantity(recipe.milkMl)} ml milk`,
    `${formatTsp(recipe.lemonJuiceTsp)} tsp lemon juice`,
  ];
  const dry = [
    ...(vanillaType === 'sugar' ? [vanillaSugar] : []),
    `${formatQuantity(recipe.flourG)} g flour (starting amount — adjust at the consistency check)`,
    `${formatTsp(recipe.bakingPowderTsp)} tsp baking powder`, `${formatTsp(recipe.bakingSodaTsp)} tsp baking soda`,
    `${formatTsp(recipe.saltTsp)} tsp salt`, `${formatTsp(recipe.cardamomTsp)} tsp ground cardamom`,
  ];
  if (options.cinnamon) dry.push(`${formatTsp(recipe.cinnamonTsp)} tsp cinnamon`);
  dry.push('A little extra flour at hand for the consistency check (add only if needed)');
  return { wet, dry, addIns: options.blueberries ? [`${formatQuantity(options.blueberryG)} g blueberries`] : [] };
}

function panName(options) { return `${options.panType === 'round' ? '30 cm round' : 'loaf'} ${options.panMaterial} pan`; }

function steps(recipe, options, combined) {
  const p = panName(options);
  const cinnamon = options.cinnamon ? `, and ${formatTsp(recipe.cinnamonTsp)} tsp cinnamon` : '';
  const vanillaType = recipe.vanillaType || options.vanillaType || 'sugar';
  const sugar = formatQuantity(recipe.sugarG);
  const flour = formatQuantity(recipe.flourG);
  const oil = formatQuantity(recipe.oilMl);
  const yogurt = formatQuantity(recipe.yogurtG);
  const milk = formatQuantity(recipe.milkMl);
  const vanillaWet = vanillaType === 'essence' ? ` and ${formatTsp(recipe.vanillaEssenceTsp)} tsp vanilla essence` : '';
  const vanillaDry = vanillaType === 'sugar' ? `${formatTsp(recipe.vaniljsockerTsp)} tsp vanilla sugar, ` : '';
  const blueberryStep = options.blueberries
    ? `Pat ${formatQuantity(options.blueberryG)} g blueberries dry, toss with 1 tbsp of the measured flour, then fold about ⅔ of them in by hand at the very end.` : null;
  const blueberryScatterStep = options.blueberries
    ? 'Scatter the remaining ⅓ of the blueberries over the top after pouring into the pan; this helps keep them from sinking into the centre.' : null;
  const panGuidance = options.panType === 'loaf' ? [
    'A loaf pan is deeper and narrower; use the longer loaf bake range at the same temperature.',
    `Do not fill a standard 1.5 L (${STANDARD_LOAF_PAN.dimensionsCm}) loaf pan above ⅔; if the batch does not fit, bake the remainder as muffins or use the round pan.`,
    'If the top browns before the center is done, tent loosely with foil and test the center with a skewer.',
  ] : [];
  const isFrozenBanana = (recipe.bananaState || options.bananaState) === 'frozen';
  const bananaStateStep = isFrozenBanana
    ? ['Thaw the previously frozen banana purée fully to room temperature — for example, in the fridge overnight and then let it reach room temperature, or in a sealed bag in a warm-water bath. After thawing, weigh the purée and its released liquid together; include and stir all released liquid back in — it carries banana flavour and sugar — and expect a wetter batter. Use the mandatory consistency check to decide any flour adjustment.']
    : [];
  const bananaPrepStep = isFrozenBanana
    ? `Use ${recipe.banana} g thawed banana purée in a bowl.`
    : `Mash ${recipe.banana} g ripe peeled banana in a bowl.`;
  const frozenBakeNote = (recipe.bananaState || options.bananaState) === 'frozen'
    ? ' If the batter is still cool, it may need a few extra minutes; rely on the center skewer, not the clock.' : '';
  const glassDonenessNote = options.panMaterial === 'glass'
    ? ' For glass, judge doneness by the centre (96–98°C or a skewer), not by the edges — glass browns and sets the edges first while the centre lags.' : '';
  const coolingStart = options.panMaterial === 'glass'
    ? 'Cool for about 10 min in the glass pan, then unmould and move to a rack — glass holds heat and keeps baking the edges and bottom.'
    : 'Cool 15 min in the pan, then move to a rack.';
  const coolingStep = `${coolingStart} Wait 45–60 min before cutting — the crumb keeps setting as it cools. Keep uncovered while cooling; a foil tent during baking is only for top browning (it does not fix over-wet batter).`;
  const sharedStart = [
    `Preheat oven to ${recipe.temp}°C, top + bottom heat, middle rack.`, `Grease/line your ${p}.`,
    ...panGuidance, ...bananaStateStep, bananaPrepStep,
  ];
  const sugarStep = `Add ${sugar} g sugar${vanillaWet} to the wet mixture. Mix ~1 min, then rest 2 min.`;
  const flourFoldGuidance = 'Once flour is added, fold BY HAND with a spatula for about 15–20 strokes, stopping as soon as no dry flour streaks remain. Never use an electric mixer or whisk after adding flour: overmixing develops gluten and can over-aerate the batter, making it tough and causing it to rise then sink. An electric whisk is fine only for the wet stage before flour.';
  const restStep = 'Rest the batter 10 min, then give it 2–3 gentle folds.';
  const bakeAndFinish = [
    ...(combined ? [`${flourFoldGuidance} ${restStep}`] : [restStep]), checkpointStep(options),
    ...(blueberryStep ? [blueberryStep] : []), 'Pour into the pan.',
    ...(blueberryScatterStep ? [blueberryScatterStep] : []), `Bake at ${recipe.temp}°C for ${recipe.time}.`,
    `Keep the oven closed for the first ~2/3 of the bake time. A cake that sinks after baking was usually under-baked in the centre or over-mixed — confirm a 96–98°C centre or a clean-ish skewer. Start checking at the low end of the range. Use a skewer at the center: it should show a few moist crumbs, never wet batter; the center should spring back gently.${glassDonenessNote}${frozenBakeNote}`,
    coolingStep,
  ];
  if (!combined) return [
    ...sharedStart, sugarStep,
    `Add the melted, cooled butter and ${oil} ml neutral oil to the wet mixture.`,
    `Add the plain yogurt and ${milk} ml milk to the wet mixture.`, 'Add the lemon juice to the wet mixture. Mix until smooth.',
    `Add the dry mixture to the wet mixture. ${flourFoldGuidance}`, ...bakeAndFinish,
  ];
  return [
    ...sharedStart, sugarStep,
    `Add ${formatQuantity(recipe.butterG)} g melted, cooled butter and ${oil} ml neutral oil.`,
    `Add ${yogurt} g plain yogurt and ${milk} ml milk.`,
    `Add ${formatTsp(recipe.lemonJuiceTsp)} tsp lemon juice. Mix until smooth.`,
    `Add ${vanillaDry}${flour} g flour (starting amount), ${formatTsp(recipe.bakingPowderTsp)} tsp baking powder, ${formatTsp(recipe.bakingSodaTsp)} tsp baking soda, ${formatTsp(recipe.saltTsp)} tsp salt, ${formatTsp(recipe.cardamomTsp)} tsp ground cardamom${cinnamon}.`,
    ...bakeAndFinish,
  ];
}

function currentPlan() {
  const recipe = calculate(S);
  return { recipe, list: ingredients(recipe, S), method: steps(recipe, S, S.viewMode === 'combined') };
}

function render() {
  const { recipe, list, method } = currentPlan();
  const combined = S.viewMode === 'combined';
  const output = $('banana-recipe-output');
  const warnings = $('banana-warnings');
  warnings.innerHTML = recipe.warnings.map(w => `<div>${w}</div>`).join('');
  warnings.hidden = recipe.warnings.length === 0;
  $('banana-moisture-note').textContent = recipe.moistureNote;
  $('banana-stat').textContent = `${recipe.temp}°C · ${recipe.time}`;
  const methodCard = `<div class="card"><div class="card-label">Method</div><ol class="recipe-steps">${method.map(step => `<li${step.startsWith('CONSISTENCY CHECK') ? ' class="checkpoint-step"' : ''}>${step}</li>`).join('')}</ol></div>`;
  if (combined) {
    output.innerHTML = methodCard;
  } else {
    const groups = [['Wet', list.wet], ['Dry', list.dry], ['Add-ins', list.addIns]];
    output.innerHTML = `<div class="card"><div class="card-label">Ingredients</div>${groups.filter(([, values]) => values.length).map(([name, values]) => `<div class="ingredient-group"><strong>${name}</strong><ul>${values.map(item => `<li>${item}</li>`).join('')}</ul></div>`).join('')}</div>${methodCard}`;
  }
}

function copyText() {
  const { recipe, list, method } = currentPlan();
  const lines = [`*Banana Cake — ${recipe.banana} g banana*`, '', `_${recipe.moistureNote}_`, '', '*Ingredients*', ...[...list.wet, ...list.dry, ...list.addIns].map(item => `• ${item}`), '', '*Method*', ...method.map((step, i) => `${i + 1}. ${step}`)];
  const text = lines.join('\n');
  const fallback = () => {
    const area = document.createElement('textarea'); area.value = text; area.setAttribute('readonly', ''); area.style.position = 'fixed'; area.style.left = '-10000px';
    document.body.appendChild(area); area.select(); const copied = document.execCommand('copy'); area.remove(); return copied;
  };
  const copyPromise = navigator.clipboard?.writeText ? navigator.clipboard.writeText(text) : Promise.reject();
  copyPromise.then(() => showCopied()).catch(() => { if (fallback()) showCopied(); });
}

function showCopied() {
  const status = $('banana-copy-status'); status.textContent = 'Copied ✓';
  window.setTimeout(() => { status.textContent = ''; }, 2000);
}

function bindToggle(id, key) {
  const button = $(id);
  button.addEventListener('click', () => { S[key] = !S[key]; if (key === 'blueberries' && S[key]) S.blueberryG = S.panType === 'round' ? 110 : 65; saveState(); restoreInputs(); render(); });
}

function bindNumber(id, apply) {
  $(id).addEventListener('input', e => { const value = Number(e.target.value); if (Number.isFinite(value)) { apply(value); render(); } });
}

function clampToRange(value, range) {
  return Math.min(range.max, Math.max(range.min, value));
}

function bindUI() {
  bindNumber('banana-weight-input', value => { S.banana = clampToRange(value, NUMBER_RANGES.banana); saveState(); });
  ['normal', 'wet'].forEach(condition => $(`banana-${condition}-btn`).addEventListener('click', () => { S.bananaCondition = condition; saveState(); restoreInputs(); render(); }));
  ['fresh', 'frozen'].forEach(state => $(`banana-${state}-btn`).addEventListener('click', () => { S.bananaState = state; saveState(); restoreInputs(); render(); }));
  ['essence', 'sugar'].forEach(type => $(`vanilla-${type}-btn`).addEventListener('click', () => { S.vanillaType = type; saveState(); restoreInputs(); render(); }));
  ['round', 'loaf'].forEach(type => $(type === 'round' ? 'pan-round-btn' : 'pan-loaf-btn').addEventListener('click', () => { S.panType = type; if (S.blueberries) S.blueberryG = type === 'round' ? 110 : 65; saveState(); restoreInputs(); render(); }));
  ['metal', 'glass'].forEach(material => $(material === 'metal' ? 'pan-metal-btn' : 'pan-glass-btn').addEventListener('click', () => { S.panMaterial = material; saveState(); restoreInputs(); render(); }));
  ['combined', 'separate'].forEach(mode => $(mode === 'combined' ? 'view-combined-btn' : 'view-separate-btn').addEventListener('click', () => { S.viewMode = mode; saveState(); restoreInputs(); render(); }));
  bindNumber('blueberry-weight-input', value => { S.blueberryG = clampToRange(value, NUMBER_RANGES.blueberryG); saveState(); });
  bindToggle('blueberry-toggle', 'blueberries'); bindToggle('cinnamon-toggle', 'cinnamon'); $('banana-copy-btn').addEventListener('click', copyText);
}

function setPressed(id, pressed) { const button = $(id); button.setAttribute('aria-pressed', String(pressed)); button.classList.toggle('active', pressed); }
function restoreInputs() {
  $('banana-weight-input').value = S.banana; $('blueberry-weight-input').value = S.blueberryG; $('blueberry-weight-row').hidden = !S.blueberries;
  setPressed('banana-normal-btn', S.bananaCondition === 'normal'); setPressed('banana-wet-btn', S.bananaCondition === 'wet');
  setPressed('banana-fresh-btn', S.bananaState === 'fresh'); setPressed('banana-frozen-btn', S.bananaState === 'frozen');
  setPressed('vanilla-essence-btn', S.vanillaType === 'essence'); setPressed('vanilla-sugar-btn', S.vanillaType === 'sugar');
  setPressed('pan-round-btn', S.panType === 'round'); setPressed('pan-loaf-btn', S.panType === 'loaf'); setPressed('pan-metal-btn', S.panMaterial === 'metal'); setPressed('pan-glass-btn', S.panMaterial === 'glass');
  setPressed('blueberry-toggle', S.blueberries); setPressed('cinnamon-toggle', S.cinnamon); setPressed('view-combined-btn', S.viewMode === 'combined'); setPressed('view-separate-btn', S.viewMode === 'separate');
}

function init() { loadState(); bindUI(); restoreInputs(); render(); }

export { ANCHORS, calculate, checkpointStep, formatTsp, ingredients, interpolate, steps };
if (typeof document !== 'undefined') document.addEventListener('DOMContentLoaded', init);
