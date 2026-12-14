/**
 * Free-cam QA deterministik (V10, ss-compare P1): kamera dipaku
 * persis dari URL supaya pasangan screenshot PC vs player bisa
 * diambil di spot/FOV yang sama berulang kali, tanpa bergantung
 * posisi avatar/pullback/smoothing.
 *
 *   ?freecam=1&cam=x,y,z&look=x,y,z&fov=70
 *   ?capture=1   (sembunyikan header+panel, screenshot bersih)
 *
 * Parsing murni + fail-loud: parameter rusak = null + alasan,
 * bukan kamera diam-diam salah tempat.
 */
export interface FreeCamSpec {
  position: [number, number, number];
  lookAt: [number, number, number];
  fov: number;
}

export const FREECAM_DEFAULT_FOV = 70; // default Roblox
export const FREECAM_MIN_FOV = 10;
export const FREECAM_MAX_FOV = 120;

function parseVec3(raw: string | null): [number, number, number] | null {
  if (!raw) return null;
  const fields = raw.split(',').map((p) => p.trim());
  // Komponen kosong/spasi ditolak: Number('') dan Number(' ')
  // sama-sama 0, jadi cam=1,,3 dulu diam-diam jadi [1,0,3] dan
  // screenshot QA diambil dari tempat yang salah (Dot PR48).
  if (fields.length !== 3 || fields.some((f) => f === '')) return null;
  const parts = fields.map((f) => Number(f));
  if (parts.some((n) => !Number.isFinite(n))) return null;
  return [parts[0]!, parts[1]!, parts[2]!];
}

export type FreeCamParse =
  | { spec: FreeCamSpec; error: null }
  | { spec: null; error: string | null };

/** error=null + spec=null = free-cam tidak diminta. */
export function parseFreeCam(params: URLSearchParams): FreeCamParse {
  if (params.get('freecam') !== '1') return { spec: null, error: null };
  const position = parseVec3(params.get('cam'));
  if (!position) {
    return { spec: null, error: 'freecam: cam=x,y,z wajib angka valid' };
  }
  const lookAt = parseVec3(params.get('look'));
  if (!lookAt) {
    return { spec: null, error: 'freecam: look=x,y,z wajib angka valid' };
  }
  if (position.every((v, i) => v === lookAt[i])) {
    return { spec: null, error: 'freecam: cam dan look tidak boleh sama' };
  }
  const fovRaw = params.get('fov');
  const fov = fovRaw === null ? FREECAM_DEFAULT_FOV : Number(fovRaw);
  if (!Number.isFinite(fov) || fov < FREECAM_MIN_FOV || fov > FREECAM_MAX_FOV) {
    return {
      spec: null,
      error: `freecam: fov harus ${FREECAM_MIN_FOV}..${FREECAM_MAX_FOV}`,
    };
  }
  return { spec: { position, lookAt, fov }, error: null };
}

export function parseCapture(params: URLSearchParams): boolean {
  return params.get('capture') === '1';
}
