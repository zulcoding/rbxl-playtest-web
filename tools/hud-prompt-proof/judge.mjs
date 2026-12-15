/**
 * Judge proof HUD+prompt generik (Astra 2026-12-15, desain 84 ->
 * minimum additions -> 94). Tiga kanal bukti independen harus
 * sepakat dalam satu sesi kontinu ter-pin artefak:
 *  1. identitas prompt terpilih SEBELUM input = trigger = dispatch,
 *  2. atribut Player otoritatif berubah tepat sekali,
 *  3. counter HUD ScreenGui yang dimaksud sinkron (id sama).
 * Judge murni: tanpa I/O; runner browser mengumpulkan snapshot
 * gameplay state (baseline stabil, pre-input, after, stability).
 * Screenshot = bukti pendukung, bukan gate.
 *
 * Dot PR59 loop1: bundle identity != runtime-session identity.
 * Semua snapshot wajib runtimeId sama (per page load), sampel
 * strictly newer (baseline<preInput<after<stability) dengan
 * jendela stabilitas minimum, attributeSource server yang
 * diiklankan, dan flag truncated afirmatif false. Bentuk
 * scenario/snapshot tidak valid = fail closed sebelum scoring.
 */

const norm = (t) => String(t ?? '').replace(/\s+/g, ' ').trim();
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isNonEmptyString = (v) => typeof v === 'string' && v.length > 0;
const isCount = (v) => Number.isInteger(v) && v >= 0;

export const ATTRIBUTE_SOURCE = 'server+client-mirror';
export const DEFAULT_STABILITY_MIN_STEPS = 30; // 0,5 dtk @60Hz

function validScenario(scenario) {
  if (!isObj(scenario)) return false;
  if (!isNonEmptyString(scenario.expectedBundleId)) return false;
  if (!isNonEmptyString(scenario.screenGuiName)) return false;
  if (!isNonEmptyString(scenario.counterPattern)) return false;
  try {
    const m = new RegExp(scenario.counterPattern, 'u').exec('');
    void m;
  } catch { return false; }
  if (!Number.isFinite(scenario.denominator) || scenario.denominator <= 0) {
    return false;
  }
  const p = scenario.prompt;
  if (!isObj(p) || !isNonEmptyString(p.actionText) ||
      (p.objectText !== undefined && !isNonEmptyString(p.objectText)) ||
      !isNonEmptyString(p.keyboardKeyCode) ||
      !Number.isFinite(p.maxActivationDistance) ||
      p.maxActivationDistance <= 0 ||
      !Number.isFinite(p.holdDuration) || p.holdDuration < 0) {
    return false;
  }
  if (!isNonEmptyString(scenario.attribute) ||
      !Number.isFinite(scenario.attributeBefore) ||
      !Number.isFinite(scenario.attributeAfter) ||
      scenario.attributeBefore === scenario.attributeAfter) {
    return false;
  }
  if (scenario.unchangedAttribute !== undefined &&
      !isNonEmptyString(scenario.unchangedAttribute)) return false;
  // Override hanya boleh menaikkan lantai 30 step, tidak
  // menurunkan jendela bukti (Dot PR59 loop2).
  if (scenario.stabilityMinSteps !== undefined &&
      (!Number.isInteger(scenario.stabilityMinSteps) ||
        scenario.stabilityMinSteps < DEFAULT_STABILITY_MIN_STEPS)) {
    return false;
  }
  return true;
}

function validSnapshotShape(s) {
  if (!isObj(s)) return false;
  if (!isNonEmptyString(s.runtimeId)) return false;
  if (!isCount(s.stepCount) || !isCount(s.respawnCount)) return false;
  if (!isCount(s.scriptErrors)) return false;
  if (typeof s.playableReady !== 'boolean') return false;
  const p = s.prompts;
  if (!isObj(p) || !isCount(p.triggers) || !isCount(p.dispatches) ||
      !Array.isArray(p.visibleIds) || !Array.isArray(p.visibleDetails)) {
    return false;
  }
  const h = s.hud;
  if (!isObj(h) || !Array.isArray(h.visibleTexts)) return false;
  if (!isObj(s.player) || !isObj(s.player.attributes)) return false;
  return true;
}

function counterMatch(texts, scenario) {
  const re = new RegExp(scenario.counterPattern, 'u');
  return texts.filter((t) => isObj(t) &&
    t.screenGuiName === scenario.screenGuiName && re.test(norm(t.text)));
}

function parseCounter(text, scenario) {
  const m = new RegExp(scenario.counterPattern, 'u').exec(norm(text));
  if (!m) return null;
  const numerator = Number(m[1]);
  const denominator = Number(m[2]);
  if (!Number.isInteger(numerator) || !Number.isInteger(denominator)) {
    return null;
  }
  return { numerator, denominator };
}

/**
 * scenario: { expectedBundleId, screenGuiName, counterPattern
 *   (regex string, grup1=numerator grup2=denominator), denominator,
 *   prompt: {actionText, objectText?, keyboardKeyCode,
 *     maxActivationDistance, holdDuration},
 *   attribute, attributeBefore, attributeAfter,
 *   unchangedAttribute?, unchangedValue?, stabilityMinSteps? }
 * evidence: { baseline, preInput, after, stability } snapshot
 *   __ROPLAY_GAMEPLAY__.getState() + {selectedPromptId}
 */
export function judgeHudPromptProof(scenario, evidence) {
  if (!validScenario(scenario) || !isObj(evidence) ||
      !isNonEmptyString(evidence.selectedPromptId)) {
    return ['scenario-or-evidence-invalid'];
  }
  const errors = new Set();
  const { baseline, preInput, after, stability, selectedPromptId } = evidence;
  const snaps = [baseline, preInput, after, stability];
  if (snaps.some((s) => !validSnapshotShape(s))) {
    return ['snapshot-shape-invalid'];
  }
  // P0-A: identitas artefak runtime, bukan niat input.
  for (const s of snaps) {
    if (s.bundleId !== scenario.expectedBundleId) errors.add('bundle-id');
    if (s.scriptErrors !== 0) errors.add('script-errors');
    if (s.playableReady !== true) errors.add('not-playable-ready');
    // Sumber atribut wajib yang diiklankan server; hilang/lain =
    // tidak ada bukti outcome otoritatif (Dot PR59).
    if (s.player.attributeSource !== ATTRIBUTE_SOURCE) {
      errors.add('attribute-source');
    }
    // Truncated wajib afirmatif false; flag hilang bukan bukti
    // telemetry lengkap (Dot PR59).
    if (s.hud.visibleTextsTruncated !== false) {
      errors.add(s.hud.visibleTextsTruncated === true
        ? 'hud-truncated' : 'hud-telemetry-incomplete');
    }
  }
  // Identitas sesi: satu runtime page load untuk semua snapshot.
  if (snaps.some((s) => s.runtimeId !== snaps[0].runtimeId)) {
    errors.add('runtime-session');
  }
  // Kontinuitas: sampel strictly newer di tiap fase (snapshot
  // identik tidak bisa memenuhi baseline/stability), respawn
  // tidak berubah, counter prompt tidak reset.
  for (let i = 1; i < snaps.length; i++) {
    if (!(snaps[i].stepCount > snaps[i - 1].stepCount)) {
      errors.add('continuity-step');
    }
    if (snaps[i].respawnCount !== snaps[0].respawnCount) {
      errors.add('continuity-respawn');
    }
    if (snaps[i].prompts.triggers < snaps[i - 1].prompts.triggers ||
        snaps[i].prompts.dispatches < snaps[i - 1].prompts.dispatches) {
      errors.add('continuity-counters');
    }
  }
  // Jendela stabilitas minimum sesudah outcome teramati.
  const minSteps = scenario.stabilityMinSteps ??
    DEFAULT_STABILITY_MIN_STEPS;
  if (stability.stepCount - after.stepCount < minSteps) {
    errors.add('stability-window');
  }
  const attr = (s) => s.player.attributes[scenario.attribute];
  const counterOf = (s) => {
    const matches = counterMatch(s.hud.visibleTexts, scenario);
    if (matches.length !== 1) {
      errors.add(matches.length === 0 ? 'hud-counter-missing'
        : 'hud-counter-ambiguous');
      return null;
    }
    const entry = matches[0];
    // Identitas elemen lengkap wajib ada (telemetry nyata
    // mengeksposnya); tanpa itu kontinuitas tidak terbukti.
    if (!isNonEmptyString(entry.id) ||
        !isNonEmptyString(entry.screenGuiId) ||
        !isNonEmptyString(entry.instancePath)) {
      errors.add('hud-counter-identity');
      return null;
    }
    const parsed = parseCounter(entry.text, scenario);
    if (!parsed) {
      errors.add('hud-counter-missing');
      return null;
    }
    return { entry, ...parsed };
  };
  // Keempat observasi HUD divalidasi identitasnya, bukan hanya
  // after/stability (Dot PR59).
  const counters = snaps.map(counterOf);
  const [baseCounter, preCounter, afterCounter, stabCounter] = counters;
  const identityOf = (c) => c && [c.entry.id, c.entry.screenGuiId,
    c.entry.instancePath].join('\u0000');
  if (counters.every(Boolean) &&
      counters.some((c) => identityOf(c) !== identityOf(counters[0]))) {
    errors.add('hud-counter-identity');
  }
  // Baseline stabil: belum ada award sebelum input; atribut+HUD sepakat.
  if (attr(baseline) !== scenario.attributeBefore ||
      attr(preInput) !== scenario.attributeBefore) {
    errors.add('award-before-input');
  }
  for (const c of [baseCounter, preCounter]) {
    if (c && (c.numerator !== scenario.attributeBefore ||
        c.denominator !== scenario.denominator)) {
      errors.add('hud-baseline');
    }
  }
  if (baseline.prompts.triggers !== preInput.prompts.triggers ||
      baseline.prompts.dispatches !== preInput.prompts.dispatches) {
    errors.add('baseline-unstable');
  }
  // P0-C: prompt terpilih dari snapshot pre-input, unik + konfigurasi.
  const details = preInput.prompts.visibleDetails;
  const ids = preInput.prompts.visibleIds;
  if (details.length !== ids.length ||
      details.some((d, i) => !isObj(d) || d.id !== ids[i])) {
    errors.add('prompt-details-inconsistent');
  }
  const candidates = details.filter((d) => isObj(d) &&
    d.actionText === scenario.prompt.actionText &&
    (scenario.prompt.objectText === undefined ||
      d.objectText === scenario.prompt.objectText));
  if (candidates.length !== 1) {
    errors.add(candidates.length === 0 ? 'prompt-not-visible'
      : 'prompt-ambiguous');
  }
  const selected = details.find((d) => isObj(d) && d.id === selectedPromptId);
  if (!selected || candidates[0]?.id !== selectedPromptId) {
    errors.add('prompt-selection');
  } else {
    if (selected.keyboardKeyCode !== scenario.prompt.keyboardKeyCode) {
      errors.add('prompt-key');
    }
    if (selected.maxActivationDistance !==
        scenario.prompt.maxActivationDistance) {
      errors.add('prompt-max-distance');
    }
    if (selected.holdDuration !== scenario.prompt.holdDuration) {
      errors.add('prompt-hold');
    }
    if (!Number.isFinite(selected.distance) || selected.distance < 0 ||
        selected.distance > selected.maxActivationDistance) {
      errors.add('prompt-distance');
    }
  }
  // Interaksi: tepat +1 trigger dan +1 dispatch, id yang sama.
  if (after.prompts.triggers !== preInput.prompts.triggers + 1) {
    errors.add('trigger-delta');
  }
  if (after.prompts.dispatches !== preInput.prompts.dispatches + 1) {
    errors.add('dispatch-delta');
  }
  if (after.prompts.lastTriggeredPromptId !== selectedPromptId ||
      after.prompts.lastDispatchedPromptId !== selectedPromptId) {
    errors.add('prompt-identity');
  }
  // P0-B: outcome otoritatif tepat sekali + atribut lain diam.
  if (attr(after) !== scenario.attributeAfter ||
      attr(stability) !== scenario.attributeAfter) {
    errors.add('attribute-outcome');
  }
  if (scenario.unchangedAttribute !== undefined) {
    for (const s of snaps) {
      if (s.player.attributes[scenario.unchangedAttribute] !==
          scenario.unchangedValue) {
        errors.add('unchanged-attribute');
      }
    }
  }
  // P0-D: HUD sinkron sesudah interaksi.
  for (const c of [afterCounter, stabCounter]) {
    if (c && (c.numerator !== scenario.attributeAfter ||
        c.denominator !== scenario.denominator)) {
      errors.add('hud-sync');
    }
  }
  // Stabilitas: tidak ada award/dispatch susulan.
  if (stability.prompts.triggers !== after.prompts.triggers ||
      stability.prompts.dispatches !== after.prompts.dispatches) {
    errors.add('stability');
  }
  return [...errors];
}
