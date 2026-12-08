/**
 * `POST /analyze-photo` response (Miku's contract, docs/api in the brief) and its parser.
 * The backend is the source of truth; anything outside the contract is dropped here, so the
 * UI never shows a field it does not understand.
 */

export const VERDICTS = ['clean', 'flooded', 'repair', 'ok', 'not_aryk'] as const;
export type Verdict = (typeof VERDICTS)[number];

export const PHOTO_CLASSES = ['leaves', 'litter', 'silt_water', 'snow_ice', 'construction', 'broken_lining', 'culvert_inlet', 'overflow'] as const;
export type PhotoClass = (typeof PHOTO_CLASSES)[number];

export const CONFIDENCES = ['low', 'medium', 'high'] as const;
export type Confidence = (typeof CONFIDENCES)[number];

/** `location` of the answer (backend/README.md): the nearest aryk among all built areas. */
export interface PhotoLocation {
  /** Area id from data/areas.json, null outside every area. (`in_pilot` is deprecated and not read.) */
  area: string | null;
  in_area: boolean;
  edge_id: string | null;
  street: string | null;
  distance_m: number | null;
}

export interface PhotoAnalysis {
  is_aryk: boolean;
  verdict: Verdict;
  /** Other verdicts the AI found, without the main one. */
  verdicts: Verdict[];
  classes: PhotoClass[];
  /** Share of the channel blocked, 0..1; null when the AI gave no estimate. */
  k_clog: number | null;
  /** The culvert inlet under a driveway is too narrow: the reason of a `repair` verdict. */
  culvert_narrowed: boolean;
  confidence: Confidence;
  explanation: string;
  location: PhotoLocation | null;
  /** Faces and licence plates the server blurred before the photo went to the AI; null if not reported. */
  privacy: PhotoPrivacy | null;
  model: string;
  /** The server keeps a coarse mark of this check on GET /signals (the user ticked "show my mark"). */
  shared: boolean;
}

export interface PhotoPrivacy {
  faces: number;
  plates: number;
}

/** The contract caps the explanation at 240 characters; the UI holds to it whatever arrives. */
export const EXPLANATION_MAX = 240;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const oneOf = <T extends string>(list: readonly T[], v: unknown): v is T => typeof v === 'string' && (list as readonly string[]).includes(v);
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

function unique<T>(items: readonly T[]): T[] {
  return [...new Set(items)];
}

const count = (v: unknown): number | null => (finite(v) && v >= 0 ? Math.floor(v) : null);

function parsePrivacy(raw: unknown): PhotoPrivacy | null {
  if (!isObject(raw)) return null;
  const faces = count(raw.faces_blurred);
  const plates = count(raw.plates_blurred);
  return faces === null || plates === null ? null : { faces, plates };
}

function parseLocation(raw: unknown): PhotoLocation | null {
  if (!isObject(raw) || typeof raw.in_area !== 'boolean') return null;
  const area = raw.in_area ? text(raw.area) : null;
  return {
    area,
    in_area: area !== null,
    edge_id: text(raw.edge_id),
    street: text(raw.street),
    distance_m: finite(raw.distance_m) && raw.distance_m >= 0 ? raw.distance_m : null,
  };
}

/** `null` when the body is not a usable answer (no known verdict). */
export function parseAnalysis(raw: unknown): PhotoAnalysis | null {
  if (!isObject(raw) || !oneOf(VERDICTS, raw.verdict)) return null;
  const verdict = raw.verdict;
  const list = Array.isArray(raw.verdicts) ? raw.verdicts : [];
  const classes = Array.isArray(raw.classes) ? raw.classes : [];
  const explanation = text(raw.explanation) ?? '';
  const isAryk = typeof raw.is_aryk === 'boolean' ? raw.is_aryk : verdict !== 'not_aryk';
  return {
    is_aryk: isAryk,
    verdict,
    verdicts: unique(list.filter((v): v is Verdict => oneOf(VERDICTS, v) && v !== verdict)),
    classes: isAryk ? unique(classes.filter((c): c is PhotoClass => oneOf(PHOTO_CLASSES, c))) : [],
    // not an aryk: the server sends k_clog 0, which is not a clog estimate
    k_clog: isAryk && finite(raw.k_clog) ? Math.min(1, Math.max(0, raw.k_clog)) : null,
    culvert_narrowed: raw.culvert_narrowed === true,
    confidence: oneOf(CONFIDENCES, raw.confidence) ? raw.confidence : 'low',
    explanation: explanation.length > EXPLANATION_MAX ? `${explanation.slice(0, EXPLANATION_MAX - 1)}…` : explanation,
    location: parseLocation(raw.location),
    privacy: parsePrivacy(raw.privacy),
    model: text(raw.model) ?? '',
    shared: raw.shared === true,
  };
}
