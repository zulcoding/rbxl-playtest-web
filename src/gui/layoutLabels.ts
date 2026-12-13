/**
 * layoutLabels (V7, ADR-0020) — penempatan label layar
 * (BillboardGui/SurfaceGui + ProximityPrompt) yang agent-readable:
 * tidak terpotong tepi viewport, tidak saling menutupi, dan tidak
 * menutupi rect HUD layar yang sudah ditempatkan (obstacle).
 *
 * Murni geometri piksel, deterministik, tanpa DOM: pemanggil
 * memberi kotak yang diinginkan (left/top/width/height) + prioritas
 * (kecil = ditempatkan dulu, tidak digeser label lain), hasil =
 * kotak final per id. Label digeser vertikal dulu (arah yang lebih
 * dekat ke posisi asal), lalu horizontal bila vertikal buntu;
 * selalu di-clamp ke viewport dengan margin. Bila ruang memang
 * tidak cukup, label tetap di dalam viewport (overlap sisa
 * diterima daripada terpotong keluar layar).
 */

export interface LabelBox {
  id: string;
  left: number;
  top: number;
  width: number;
  height: number;
  /** Kecil ditempatkan dulu (prompt quest < billboard). */
  priority?: number;
}

export interface PlacedLabel extends LabelBox {
  /** true bila kotak final beda dari yang diinginkan. */
  moved: boolean;
}

export interface LayoutViewport {
  width: number;
  height: number;
}

export const LABEL_MARGIN = 8;
const GAP = 6;

export function clampBoxToViewport<T extends Omit<LabelBox, 'id'>>(
  box: T,
  viewport: LayoutViewport,
  margin = LABEL_MARGIN,
): T {
  const maxLeft = Math.max(margin, viewport.width - margin - box.width);
  const maxTop = Math.max(margin, viewport.height - margin - box.height);
  return {
    ...box,
    left: Math.min(Math.max(box.left, margin), maxLeft),
    top: Math.min(Math.max(box.top, margin), maxTop),
  };
}

function overlaps(
  a: Omit<LabelBox, 'id'>,
  b: Omit<LabelBox, 'id'>,
  gap = GAP,
): boolean {
  return (
    a.left < b.left + b.width + gap &&
    a.left + a.width + gap > b.left &&
    a.top < b.top + b.height + gap &&
    a.top + a.height + gap > b.top
  );
}

/**
 * Tempatkan semua label: urut prioritas lalu id (deterministik),
 * tiap label di-clamp, lalu digeser menjauhi obstacle + label
 * yang sudah ditempatkan. Kandidat geser: bawah/atas obstacle
 * yang bertabrakan (pilih yang lebih dekat ke top asal), lalu
 * kanan/kiri; kandidat pertama yang bebas + di dalam viewport
 * menang. Iterasi dibatasi supaya label banyak tidak mahal.
 */
export function resolveLabelLayout(
  labels: readonly LabelBox[],
  viewport: LayoutViewport,
  obstacles: readonly Omit<LabelBox, 'id'>[] = [],
  margin = LABEL_MARGIN,
): PlacedLabel[] {
  const ordered = [...labels].sort((a, b) =>
    (a.priority ?? 0) - (b.priority ?? 0) ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const placed: PlacedLabel[] = [];
  const blockers: Array<Omit<LabelBox, 'id'>> = obstacles.map((o) => ({ ...o }));

  for (const label of ordered) {
    const wanted = clampBoxToViewport(label, viewport, margin);
    let box: LabelBox = { ...wanted };
    const collides = (candidate: LabelBox) =>
      blockers.some((b) => overlaps(candidate, b));

    // Geser iteratif: tiap langkah menjauhi blocker pertama yang
    // bertabrakan ke arah terdekat dari posisi asal.
    for (let step = 0; step < 24 && collides(box); step++) {
      const blocker = blockers.find((b) => overlaps(box, b))!;
      const candidates: LabelBox[] = [
        { ...box, top: blocker.top + blocker.height + GAP },
        { ...box, top: blocker.top - box.height - GAP },
        { ...box, left: blocker.left + blocker.width + GAP },
        { ...box, left: blocker.left - box.width - GAP },
      ].map((c) => clampBoxToViewport(c, viewport, margin));
      // Kandidat bebas terdekat ke posisi asal; bila tidak ada
      // yang bebas, kandidat yang mengurangi tabrakan terbanyak.
      const score = (c: LabelBox) => {
        const hits = blockers.filter((b) => overlaps(c, b)).length;
        const dist = Math.abs(c.left - wanted.left) +
          Math.abs(c.top - wanted.top);
        return hits * 100000 + dist;
      };
      candidates.sort((a, b) => score(a) - score(b));
      const best = candidates[0]!;
      if (best.left === box.left && best.top === box.top) break;
      box = best;
    }

    const result: PlacedLabel = {
      ...box,
      moved: box.left !== label.left || box.top !== label.top,
    };
    placed.push(result);
    blockers.push({
      left: box.left, top: box.top, width: box.width, height: box.height,
    });
  }
  return placed;
}

/** Rect layar yang tumpang tindih (untuk tes/gerbang screenshot). */
export function rectsOverlap(
  a: Omit<LabelBox, 'id'>,
  b: Omit<LabelBox, 'id'>,
): boolean {
  return overlaps(a, b, 0);
}
