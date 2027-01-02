// Staged LD requires explicit server and build opt-in. All is a recognised,
// unavailable scope. Never downgrade a blocked link to a Policy request.
export const LD_CONTRACT = 'ld-v1';

export type EventScope = 'policy' | 'ld' | 'all';
export type EventKind = 'policy' | 'ld';

export const EVENT_SCOPES: EventScope[] = ['all', 'policy', 'ld'];
export const DEFAULT_SCOPE: EventScope = 'policy';

export const eventScopeOptions: Array<{ value: EventScope; label: string }> = [
  { value: 'policy', label: 'Policy only' },
  { value: 'ld', label: 'LD only' },
];

export const POLICY_DIVISIONS = ['hspolicy', 'ndtceda'];
export const LD_DIVISIONS = ['hsld'];

type QueryValue = string | string[] | undefined;

const first = (value: QueryValue) => (Array.isArray(value) ? value[0] : value);

/**
 * Reads the `event` URL param. Missing or unrecognised values mean policy, so old
 * links never pick up LD. Returns `requested` so the UI can tell the user that
 * an LD/All link is unavailable instead of silently showing policy as LD.
 */
export const parseEventParam = (value: QueryValue): EventScope => {
  if (Array.isArray(value) && value.length > 1) return 'all'; // Block ambiguous links.
  const raw = (first(value) || '').trim().toLowerCase();
  return (EVENT_SCOPES as string[]).includes(raw) ? raw as EventScope : DEFAULT_SCOPE;
};

/** The build flag. Pass `process.env.NEXT_PUBLIC_ISOLATED_LD` (Next inlines that exact expression). */
export const isLdBuildEnabled = (flag: string | undefined) => flag === 'true';

// Old servers and inconsistent responses never unlock this route.
export const serverLdFlag = (data: unknown): boolean => {
  if (!data || typeof data !== 'object') return false;
  const { scope_contract, ld_enabled, scopes } = data as Record<string, unknown>;
  if (scope_contract !== LD_CONTRACT || ld_enabled !== false || !scopes || typeof scopes !== 'object') return false;
  const allowed = scopes as Record<string, unknown>;
  return allowed.policy === true && allowed.ld === true && allowed.all === false;
};

export type LdGate = 'enabled' | 'disabled' | 'pending';

// Check /events separately from ordinary Policy traffic.
export const ldGate = (buildEnabled: boolean, serverEnabled: boolean | undefined): LdGate => {
  if (!buildEnabled || serverEnabled === false) return 'disabled';
  if (serverEnabled === undefined) return 'pending';
  return 'enabled';
};

/** Scopes other than policy need LD to be enabled. */
export const scopeNeedsLd = (scope: EventScope) => scope !== 'policy';

export type ScopeDecision =
  | { action: 'request'; scope: EventScope }
  | { action: 'wait' }
  | { action: 'blocked'; requested: EventScope };

/** Decides whether a search for `scope` may be sent now. Never downgrades LD/All to policy. */
export const decideScope = (scope: EventScope, gate: LdGate): ScopeDecision => {
  if (scope === 'all') return { action: 'blocked', requested: scope };
  if (!scopeNeedsLd(scope)) return { action: 'request', scope };
  if (gate === 'enabled') return { action: 'request', scope };
  if (gate === 'pending') return { action: 'wait' };
  return { action: 'blocked', requested: scope };
};

/** Encodes params with encodeURIComponent so `&`, `#`, `+`, `%` in queries survive. */
export const buildApiUrl = (base: string, path: string, params: Record<string, string | number | boolean | undefined | null>) => {
  const parts = Object.entries(params)
    .filter(([, value]) => value !== undefined && value !== null)
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`);
  return `${base}${path}${parts.length ? `?${parts.join('&')}` : ''}`;
};

/** decodeURI that never throws on a stray `%` in an old or hand-typed URL. */
export const safeDecode = (value: string) => {
  try {
    return decodeURI(value);
  } catch (e) {
    return value;
  }
};

/** URL params the query page owns, in a stable order. `event` is omitted for policy. */
export const URL_KEYS = [
  'search', 'event', 'divisions', 'start_date', 'end_date', 'exclude_sides', 'exclude_division', 'exclude_years', 'exclude_schools', 'include_schools', 'cite_match', 'use_personal',
] as const;
export type UrlKey = typeof URL_KEYS[number];

/**
 * Merges updates into the current URL params. Unknown keys are dropped, `reset`
 * keys removed, and `event=policy` is canonicalised away so policy URLs look like
 * the old ones.
 */
export const mergeUrlParams = (
  current: Record<string, QueryValue>,
  updates: Partial<Record<UrlKey, string | undefined>>,
  reset: string[] = [],
): Record<string, string> => {
  const out: Record<string, string> = {};
  URL_KEYS.forEach((key) => {
    const value = updates[key] || (key === 'event' ? parseEventParam(current[key]) : first(current[key]));
    if (value) out[key] = value;
  });
  reset.forEach((key) => { delete out[key]; });
  if (out.event !== undefined && parseEventParam(out.event) === 'policy') delete out.event;
  return out;
};

/** Filter params (no search text, cursor or tokens) that must accompany both /query and /card. */
export const FILTER_KEYS = ['start_date', 'end_date', 'exclude_sides', 'exclude_division', 'exclude_years', 'exclude_schools', 'include_schools', 'cite_match', 'use_personal'] as const;

export const toUnixDate = (date: string) => {
  const time = new Date(date).getTime();
  return Number.isNaN(time) ? undefined : Math.floor(time / 1000);
};

/** Converts URL params to the API's filter params, always naming the event explicitly. */
export const buildFilterParams = (urlParams: Record<string, QueryValue>, scope: EventScope) => {
  const params: Record<string, string | number> = { event: scope };
  if (scope === 'ld') params.scope_contract = LD_CONTRACT;
  FILTER_KEYS.forEach((key) => {
    const value = first(urlParams[key]);
    if (!value) return;
    if (key === 'start_date' || key === 'end_date') {
      const unix = toUnixDate(value);
      if (unix !== undefined) params[key] = unix;
    } else {
      params[key] = value;
    }
  });
  return params;
};

/** Stable key for a filter scope, used to namespace cached cards. */
export const scopeKey = (filterParams: Record<string, string | number>) => {
  return JSON.stringify(Object.keys(filterParams).sort().map((key) => [key, filterParams[key]]));
};

export type RawResult = Record<string, any>;

export type ScopedResult = {
  id: string;
  occurrence_id?: string;
  event: EventKind;
  division?: string;
  tag: string;
  cite: string;
  year?: string;
  side?: string;
  school?: string;
  s3_url?: string;
  download_url?: string | string[];
  cite_emphasis?: [[number, number]];
};

const excludedDivisions = (excludeDivision: QueryValue) => (first(excludeDivision) || '').split(',').map((d) => d.trim()).filter(Boolean);

const validSeason = (year: unknown) => (typeof year === 'string' || typeof year === 'number') && /^[1-9][0-9]$/.test(String(year));

/** High school exclusion (`hspolicy`) also excludes LD (`hsld`). */
export const isDivisionExcluded = (division: string | undefined, excludeDivision: QueryValue) => {
  if (!division) return false;
  const excluded = excludedDivisions(excludeDivision);
  if (excluded.includes(division)) return true;
  return division === 'hsld' && excluded.includes('hspolicy');
};

/**
 * Infers a result's event. Old servers send no `event`; those results are policy
 * only when the request was policy-only. Results whose event and division disagree
 * are rejected (undefined).
 */
export const resultEvent = (raw: RawResult, scope: EventScope): EventKind | undefined => {
  const division = typeof raw.division === 'string' ? raw.division : undefined;
  let event: EventKind | undefined;
  if (raw.event === 'ld' || raw.event === 'policy') event = raw.event;
  else if (raw.event === undefined || raw.event === null) event = scope === 'policy' ? 'policy' : undefined;
  if (!event) return undefined;
  if (event === 'ld' && (division !== 'hsld' || !validSeason(raw.year))) return undefined;
  if (division) {
    if (event === 'ld' && !LD_DIVISIONS.includes(division)) return undefined;
    if (event === 'policy' && LD_DIVISIONS.includes(division)) return undefined;
  }
  return event;
};

export const scopeAllows = (scope: EventScope, event: EventKind) => scope === event;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Accept only the one canonical URL shape emitted by wiki_download_url.
// Punctuation inside a real filename must remain encoded as path data.
const ldEndpoint = 'https://api.opencaselist.com/v1/download?path=';
export const ldDownloadUrl = (value: unknown, year?: unknown): string | undefined => {
  if (typeof value !== 'string' || !value.startsWith(ldEndpoint) || value.length > 3072 + ldEndpoint.length) return undefined;
  try {
    const path = decodeURIComponent(value.slice(ldEndpoint.length));
    const parts = path.split('/');
    if (parts.length !== 4 || !/^hsld[1-9][0-9]$/.test(parts[0])
      || (year !== undefined && parts[0] !== `hsld${year}`) || new TextEncoder().encode(path).length > 1024
      || parts.some((part) => ['', '.', '..'].includes(part.trim()))
      || /[%\\]/.test(path) || /[\p{C}\p{Z}]/u.test(path.replace(/ /g, ''))) return undefined;
    if (parts[3].includes('.') && !/^.+\.docx$/i.test(parts[3])) return undefined;
    const encoded = encodeURIComponent(path).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
    return ldEndpoint + encoded === value ? value : undefined;
  } catch {
    return undefined;
  }
};

/**
 * Normalises one page of /query results for the requested scope. Anything outside
 * the scope, inconsistent, excluded by division, or LD without a valid
 * occurrence_id is dropped. LD accepts one canonical source per occurrence.
 */
export const normalizeResults = (rawResults: unknown, scope: EventScope, urlParams: Record<string, QueryValue>) => {
  const kept: ScopedResult[] = [];
  let dropped = 0;
  (Array.isArray(rawResults) ? rawResults : []).forEach((raw: RawResult) => {
    if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !raw.id) { dropped += 1; return; }
    const event = resultEvent(raw, scope);
    if (raw.year != null && (first(urlParams.exclude_years) || '').split(',').includes(String(raw.year))) { dropped += 1; return; }
    if (!event || !scopeAllows(scope, event) || isDivisionExcluded(raw.division, urlParams.exclude_division)) { dropped += 1; return; }
    const occurrence = typeof raw.occurrence_id === 'string' && UUID.test(raw.occurrence_id) ? raw.occurrence_id : undefined;
    if (event === 'ld' && !occurrence) { dropped += 1; return; }
    const result: ScopedResult = {
      id: raw.id,
      event,
      tag: typeof raw.tag === 'string' ? raw.tag : '',
      cite: typeof raw.cite === 'string' ? raw.cite : '',
      ...(occurrence && { occurrence_id: occurrence }),
      ...(typeof raw.division === 'string' && { division: raw.division }),
      ...(raw.year !== undefined && { year: String(raw.year) }),
      ...(event === 'policy' && typeof raw.side === 'string' && { side: raw.side }),
      ...(event === 'policy' && typeof raw.school === 'string' && { school: raw.school }),
      ...(Array.isArray(raw.cite_emphasis) && { cite_emphasis: raw.cite_emphasis as [[number, number]] }),
    };
    if (event === 'policy') {
      if (raw.s3_url) result.s3_url = raw.s3_url;
      if (raw.download_url) result.download_url = raw.download_url;
    } else {
      const url = ldDownloadUrl(raw.download_url, raw.year);
      if (url) {
        result.download_url = url;
        const [, school] = decodeURIComponent(url.slice(ldEndpoint.length)).split('/');
        if (raw.school === school) {
          result.school = school;
          if (raw.side === 'A' || raw.side === 'N') result.side = raw.side;
        }
      }
    }
    kept.push(result);
  });
  return { results: kept, dropped };
};

/** Cache key for a card: scope + event + objectId + occurrence. */
export const cardKey = (scope: string, result: Pick<ScopedResult, 'id' | 'event' | 'occurrence_id' | 'year'>) => {
  return `${scope}|${result.event}|${result.id}|${result.occurrence_id || ''}`;
};

/** Params for /card: identity plus the same filter params as the search (event set to the result's event). */
export const buildCardParams = (result: Pick<ScopedResult, 'id' | 'event' | 'occurrence_id' | 'year'>, filterParams: Record<string, string | number>) => {
  if (filterParams.event !== result.event) throw new Error('Inconsistent card scope');
  return {
    ...filterParams,
    event: result.event,
    id: result.id,
    ...(result.occurrence_id && { occurrence_id: result.occurrence_id }),
  };
};

/**
 * Validates a /card response against the result that was clicked. Rejects a card
 * from another event or occurrence (no wrong-event fallback). LD accepts only the verified download URL.
 */
export const validateCard = (card: unknown, result: Pick<ScopedResult, 'id' | 'event' | 'occurrence_id' | 'year'>) => {
  if (!card || typeof card !== 'object') return undefined;
  const c = card as Record<string, any>;
  if (c.id !== result.id) return undefined;
  const cardEvent = c.event === 'ld' || c.event === 'policy' ? c.event : undefined;
  if (result.event === 'ld') {
    if (!serverLdFlag(c) || !result.occurrence_id || !UUID.test(result.occurrence_id) || cardEvent !== 'ld') return undefined;
    if (c.occurrence_id !== result.occurrence_id) return undefined;
    if (c.division !== 'hsld' || !validSeason(c.year)
      || (result.year !== undefined && String(c.year) !== result.year)) return undefined;
  } else {
    if (c.event !== undefined && cardEvent !== 'policy') return undefined;
    if (typeof c.division === 'string' && LD_DIVISIONS.includes(c.division)) return undefined;
    if (result.occurrence_id && c.occurrence_id !== result.occurrence_id) return undefined;
  }
  if (!Array.isArray(c.body)) return undefined;
  const validated: Record<string, any> = { ...c, event: result.event };
  if (result.event === 'ld') {
    const url = ldDownloadUrl(c.download_url, c.year);
    validated.download_url = url;
    delete validated.openSourcePath;
    delete validated.s3_url;
    const [, school, team, filename] = url ? decodeURIComponent(url.slice(ldEndpoint.length)).split('/') : [];
    if (!url || c.school !== school || c.team !== team || c.filename !== filename) {
      delete validated.side;
      delete validated.team;
      delete validated.school;
      delete validated.filename;
    } else if (c.side !== 'A' && c.side !== 'N') delete validated.side;
  }
  return validated;
};

/** Duplicate merging must never cross events. */
export const canMergeResults = (a: Pick<ScopedResult, 'event'>, b: Pick<ScopedResult, 'event'>) => a.event === b.event;

/** Analytics props: only policy searches are tracked, without the event field. */
export const analyticsProps = (urlParams: Record<string, string>): Record<string, string> | undefined => {
  if (parseEventParam(urlParams.event) !== 'policy') return undefined;
  const rest = { ...urlParams };
  delete rest.event;
  return rest;
};

/**
 * Monotonic generation counter for stale-response protection. Any response whose
 * generation is not current (a newer search, scope change, or back/forward
 * navigation happened) is discarded.
 */
export const createRequestTracker = () => {
  let generation = 0;
  return {
    next: () => { generation += 1; return generation; },
    current: () => generation,
    isCurrent: (g: number) => g === generation,
  };
};

export const eventLabel = (event: EventKind) => (event === 'ld' ? 'LD' : 'Policy');

export const asUrlList = (url?: string | string[]) => {
  if (Array.isArray(url)) return url;
  return url ? [url] : [];
};

// Preserve string-similarity's whitespace removal and UTF-16 pairs, including repeats.
// Each pair of 16-bit code units fits exactly in one unsigned 32-bit integer.
const bigrams = (value: string) => {
  const text = value.replace(/\s+/g, '');
  const pairs = new Uint32Array(Math.max(0, text.length - 1));
  for (let i = 0; i < pairs.length; i += 1) {
    pairs[i] = text.charCodeAt(i) * 65536 + text.charCodeAt(i + 1);
  }
  return { text, pairs: pairs.sort() };
};

type Bigrams = ReturnType<typeof bigrams>;

const diceAbove = (left: Bigrams, right: Bigrams, threshold: number) => {
  if (left.text === right.text) return threshold < 1;
  const a = left.pairs;
  const b = right.pairs;
  if (!a.length || !b.length) return threshold < 0;
  const total = a.length + b.length;
  let i = 0;
  let j = 0;
  let common = 0;
  while (i < a.length && j < b.length) {
    // At best, every remaining pair in the shorter suffix matches.
    const upper = common + Math.min(a.length - i, b.length - j);
    if ((2 * upper) / total <= threshold) return false;
    if (a[i] === b[j]) {
      common += 1;
      i += 1;
      j += 1;
    } else if (a[i] < b[j]) i += 1;
    else j += 1;
  }
  return (2 * common) / total > threshold;
};

/**
 * Collapses near-duplicate results (tag + cite similarity above `threshold`) into
 * the first occurrence, merging download links. Never merges across events, and
 * never combines different LD occurrences’ links.
 */
export const mergeDuplicateResults = (
  results: ScopedResult[],
  similarity?: (a: string, b: string) => number,
  threshold = 0.95,
): ScopedResult[] => {
  const kept: Bigrams[] = [];
  return results.reduce<ScopedResult[]>((acc, result) => {
    const text = `${result.tag} ${result.cite}`;
    const profile = similarity ? undefined : bigrams(text);
    const existingIndex = acc.findIndex((r, index) => canMergeResults(r, result) && (
      profile ? diceAbove(kept[index], profile, threshold)
        : similarity && similarity(`${r.tag} ${r.cite}`, text) > threshold
    ));
    if (existingIndex === -1) {
      if (profile) kept.push(profile);
      acc.push(result);
      return acc;
    }
    const existing = acc[existingIndex];
    if (existing.event !== 'policy') return acc;
    const merged = asUrlList(existing.download_url);
    asUrlList(result.download_url).forEach((url) => { if (!merged.includes(url)) merged.push(url); });
    const next = [...acc];
    next[existingIndex] = { ...existing, ...(merged.length && { download_url: merged.length === 1 ? merged[0] : merged }) };
    return next;
  }, []);
};

/** Appends a page without repeating a result already shown (same event, id and occurrence). */
export const appendPage = (previous: ScopedResult[], page: ScopedResult[]) => {
  const seen = new Set(previous.map((r) => cardKey('', r)));
  return [...previous, ...page.filter((r) => {
    const key = cardKey('', r);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  })];
};
