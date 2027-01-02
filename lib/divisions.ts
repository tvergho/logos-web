import {
  buildFilterParams, normalizeResults, serverLdFlag, ScopedResult,
} from './eventScope';
import { divisionOptions } from './constants';

type Url = Record<string, string | string[] | undefined>;
export const all = divisionOptions.map((d) => d.value);
export const policy = all.filter((d) => d !== 'hsld');
export const contract = 'library-v1';

export function selection(url: Url) {
  const raw = url.divisions;
  if (raw !== undefined) {
    if (url.event || url.exclude_division || typeof raw !== 'string') return [];
    const parts = raw.split(',');
    if (parts.some((d) => !all.includes(d))) return [];
    return all.filter((d) => parts.includes(d));
  }
  // Old explicit links retain their original meaning. No silent downgrade.
  if (url.event !== undefined && !['ld', 'policy', 'all'].includes(url.event as string)) return [];
  let options = all;
  if (url.event === 'ld') options = ['hsld'];
  if (url.event === 'policy' || (!url.event && url.exclude_division)) options = policy;
  const excluded = String(url.exclude_division || '').split(',');
  return options.filter((d) => !excluded.includes(d)
    && !(d === 'hsld' && excluded.includes('hspolicy')));
}

// Keep one-school links short even with the full combined directory. An
// explicit empty selection must survive navigation without becoming "all".
export function schoolFilter(directory: string[], selected: string[]) {
  const names = new Set(selected);
  const excluded = directory.filter((name) => !names.has(name));
  if (!excluded.length) return {};
  const include = JSON.stringify(selected);
  const exclude = excluded.join(',');
  if (!selected.length || excluded.some((name) => name.includes(','))
    || encodeURIComponent(include).length < encodeURIComponent(exclude).length) {
    return { include_schools: include };
  }
  return { exclude_schools: exclude };
}

export function selectedSchools(url: Url, directory: string[]) {
  if (url.include_schools !== undefined) {
    try {
      const names = JSON.parse(String(url.include_schools));
      return new Set<string>(Array.isArray(names) ? names : []);
    } catch { return new Set<string>(); }
  }
  const excluded = new Set(String(url.exclude_schools || '').split(','));
  return new Set(directory.filter((name) => !excluded.has(name)));
}

export function scopeFor(url: Url, available: boolean) {
  const selected = selection(url);
  const wantsLd = selected.includes('hsld');
  const unavailable = wantsLd && !available;
  const active = selected.filter((d) => d !== 'hsld' || available);
  const params = buildFilterParams(url, 'policy');
  delete params.event;
  delete params.exclude_division;
  Object.assign(params, { contract, divisions: active.join(',') });
  return {
    selected, active, unavailable, params,
  };
}

export type Plan = ReturnType<typeof scopeFor>;

export function readPage(data: any, plan: Plan, offset: number, previous?: string) {
  const invalid = () => { throw new Error('Inconsistent result page'); };
  if (!Array.isArray(data?.results) || data.contract !== contract || data.complete !== true
    || (plan.active.includes('hsld') && !serverLdFlag(data))
    || typeof data.snapshot !== 'string' || !data.snapshot || (offset && data.snapshot !== previous)
    || data.divisions?.join(',') !== [...plan.active].sort().join(',')
    || !Number.isSafeInteger(data.cursor)
    || (data.cursor !== offset && (!data.results.length || data.cursor !== offset + data.results.length))) invalid();
  const seen = new Set<string>();
  const results: ScopedResult[] = data.results.map((raw: any) => {
    const event = raw?.event === 'ld' ? 'ld' : 'policy';
    if (raw?.event !== event) invalid();
    const [item] = normalizeResults([raw], event, { exclude_years: String(plan.params.exclude_years || '') }).results;
    const personal = plan.params.use_personal === 'true' && event === 'policy' && raw.source === 'personal' && !item?.division;
    if (!item || seen.has(item.occurrence_id || '') || (!personal && !plan.active.includes(item.division || ''))
      || !item.occurrence_id) invalid();
    seen.add(item.occurrence_id || '');
    return personal ? { ...item, division: 'personal' } : item;
  });
  return { results, snapshot: data.snapshot, next: data.cursor > offset ? data.cursor : null };
}
