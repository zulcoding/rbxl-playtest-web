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
 */

const norm = (t) => String(t ?? '').replace(/\s+/g, ' ').trim();

function counterMatch(texts, scenario) {
  const re = new RegExp(scenario.counterPattern, 'u');
  return texts.filter((t) =>
    t.screenGuiName === scenario.screenGuiName && re.test(norm(t.text)));
}

function parseCounter(text, scenario) {
  const m = new RegExp(scenario.counterPattern, 'u').exec(norm(text));
  if (!m) return null;
  return { numerator: Number(m[1]), denominator: Number(m[2]) };
}

/**
 * scenario: { expectedBundleId, screenGuiName, counterPattern
 *   (regex string, grup1=numerator grup2=denominator),
 *   prompt: {actionText, objectText?, keyboardKeyCode,
 *     maxActivationDistance, holdDuration},
 *   attribute, attributeBefore, attributeAfter,
 *   unchangedAttribute?, unchangedValue? }
 * evidence: { baseline, preInput, after, stability } snapshot
 *   __ROPLAY_GAMEPLAY__.getState() + {selectedPromptId}
 */
export function judgeHudPromptProof(scenario, evidence) {
  const errors = new Set();
  const { baseline, preInput, after, stability, selectedPromptId } = evidence;
  const snaps = [baseline, preInput, after, stability];
  if (snaps.some((s) => !s || typeof s !== 'object')) {
    return ['snapshot-missing'];
  }
  // P0-A: identitas artefak runtime, bukan niat input.
  for (const s of snaps) {
    if (s.bundleId !== scenario.expectedBundleId) errors.add('bundle-id');
    if (s.scriptErrors !== 0) errors.add('script-errors');
    if (s.playableReady !== true) errors.add('not-playable-ready');
  }
  // Kontinuitas: step maju monoton, respawn tidak berubah,
  // counter prompt tidak reset (runtime tidak diganti/reload).
  for (let i = 1; i < snaps.length; i++) {
    if (!(snaps[i].stepCount >= snaps[i - 1].stepCount)) {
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
  const attr = (s) => s.player?.attributes?.[scenario.attribute];
  const counterOf = (s) => {
    if (s.hud?.visibleTextsTruncated) errors.add('hud-truncated');
    const matches = counterMatch(s.hud?.visibleTexts ?? [], scenario);
    if (matches.length !== 1) {
      errors.add(matches.length === 0 ? 'hud-counter-missing'
        : 'hud-counter-ambiguous');
      return null;
    }
    return { entry: matches[0], ...parseCounter(matches[0].text, scenario) };
  };
  // Baseline stabil: belum ada award sebelum input; atribut+HUD sepakat.
  const baseCounter = counterOf(baseline);
  const preCounter = counterOf(preInput);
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
  const details = preInput.prompts.visibleDetails ?? [];
  const ids = preInput.prompts.visibleIds ?? [];
  if (details.length !== ids.length ||
      details.some((d, i) => d.id !== ids[i])) {
    errors.add('prompt-details-inconsistent');
  }
  const candidates = details.filter((d) =>
    d.actionText === scenario.prompt.actionText &&
    (scenario.prompt.objectText === undefined ||
      d.objectText === scenario.prompt.objectText));
  if (candidates.length !== 1) {
    errors.add(candidates.length === 0 ? 'prompt-not-visible'
      : 'prompt-ambiguous');
  }
  const selected = details.find((d) => d.id === selectedPromptId);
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
      if (s.player?.attributes?.[scenario.unchangedAttribute] !==
          scenario.unchangedValue) {
        errors.add('unchanged-attribute');
      }
    }
  }
  // P0-D: HUD sinkron, elemen counter yang sama sebelum/sesudah.
  const afterCounter = counterOf(after);
  const stabCounter = counterOf(stability);
  for (const c of [afterCounter, stabCounter]) {
    if (c && (c.numerator !== scenario.attributeAfter ||
        c.denominator !== scenario.denominator)) {
      errors.add('hud-sync');
    }
    if (c && preCounter && c.entry.id !== preCounter.entry.id) {
      errors.add('hud-counter-identity');
    }
  }
  // Stabilitas: tidak ada award/dispatch susulan.
  if (stability.prompts.triggers !== after.prompts.triggers ||
      stability.prompts.dispatches !== after.prompts.dispatches) {
    errors.add('stability');
  }
  return [...errors];
}
