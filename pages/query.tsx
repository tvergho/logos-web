/* eslint-disable jsx-a11y/anchor-is-valid */
import {
  useState, useEffect, useRef, useCallback,
} from 'react';
import Head from 'next/head';
import { RangeKeyDict } from 'react-date-range';
import { useRouter } from 'next/router';
import { format } from 'date-fns';
import Link from 'next/link';
import {
  scopeFor, Plan, readPage, all, policy, contract,
} from '../lib/divisions';
import StyleSelect from '../components/StyleSelect';
import {
  InputBox, SearchResults, CardDetail, Filters,
} from '../components/query';
import * as apiService from '../services/api';
import {
  ScopedResult, isLdBuildEnabled, serverLdFlag, mergeUrlParams,
  cardKey, validateCard, createRequestTracker, safeDecode, asUrlList, UrlKey,
} from '../lib/eventScope';
import {
  SideOption, sideOptions, yearOptions, YearOption, SchoolOption,
} from '../lib/constants';

// Next inlines this exact expression at build time.
const LD_BUILD_ENABLED = isLdBuildEnabled(process.env.NEXT_PUBLIC_ISOLATED_LD);

type SearchContext = {
  generation: number;
  text: string;
  plan: Plan;
  route: string;
  snapshot?: string;
  seen: Set<string>;
};

const QueryPage = () => {
  const router = useRouter();
  const { query: routerQuery } = router;
  const {
    search: urlSearch, start_date, end_date, exclude_sides, exclude_years, exclude_schools, cite_match,
  } = routerQuery;
  const [query, setQuery] = useState('');
  const [citeSearch, setCiteSearch] = useState('');
  const [results, setResults] = useState<ScopedResult[]>([]);
  const [cards, setCards] = useState<Record<string, any>>({});
  const [cardErrors, setCardErrors] = useState<Record<string, string>>({});
  const [selected, setSelected] = useState<{ result: ScopedResult; key: string } | null>(null);
  const [loading, setLoading] = useState(false);
  const [nextPage, setNextPage] = useState<number | null>(null);
  const [failed, setFailed] = useState<false | 'busy' | 'unavailable' | 'expired' | 'error'>(false);
  const [retry, setRetry] = useState(0);
  const [serverLd, setServerLd] = useState<boolean | undefined>(undefined);
  const [schools, setSchools] = useState<SchoolOption[]>([]);
  const tracker = useRef(createRequestTracker());
  const context = useRef<SearchContext | null>(null);
  const inflight = useRef(false);
  const selectionId = useRef(0);
  // In a Policy-only build, a plain search never asks for LD.
  const queryScope = !LD_BUILD_ENABLED && routerQuery.event === undefined
    && routerQuery.divisions === undefined ? { ...routerQuery, event: 'policy' } : routerQuery;
  const plan = scopeFor(queryScope, LD_BUILD_ENABLED && serverLd === true);
  const pending = LD_BUILD_ENABLED && serverLd === undefined && plan.selected.includes('hsld') && !plan.incompatible;
  const explicitLd = !!routerQuery.event || !!routerQuery.divisions;
  const blocked = !plan.active.length || (plan.unavailable && explicitLd && !plan.incompatible);
  const routeKey = JSON.stringify([plan.params, plan.selected, urlSearch, pending, blocked, retry]);
  const [currentRoute, setCurrentRoute] = useState('');
  const isCurrent = currentRoute === routeKey && !pending && !blocked;
  const excludedSchoolNames = new Set(String(exclude_schools || '').split(','));
  const urlSelectedSides = sideOptions.filter((side) => !exclude_sides?.includes(side.name));
  const urlSelectedYears = yearOptions.filter((year) => !exclude_years?.includes(year.name));
  const urlSelectedSchools = schools.filter((school) => !excludedSchoolNames.has(school.name));
  const [dateRange, setDateRange] = useState({
    startDate: new Date(), endDate: new Date(), key: 'selection',
  });

  useEffect(() => {
    apiService.getSchools().then(({ colleges }) => {
      setSchools(colleges.map((name: string, id: number) => ({ name, id })));
    }).catch(() => setSchools([]));
  }, []);

  useEffect(() => {
    if (!LD_BUILD_ENABLED) return undefined;
    let active = true;
    apiService.getEvents().then((data) => {
      if (active) setServerLd(data?.contract === contract && serverLdFlag(data));
    }).catch(() => { if (active) setServerLd(false); });
    return () => { active = false; };
  }, [retry]);

  const updateUrl = (params: Partial<Record<UrlKey, string | undefined>>, reset?: string[]) => {
    const next = mergeUrlParams(routerQuery, params, reset);
    // Preserve explicit legacy Policy scope when changing another filter.
    if (routerQuery.event === 'policy' && !next.divisions) next.event = 'policy';
    return router.push({ pathname: '/query', query: next }, undefined, { scroll: !params.divisions });
  };

  const choose = (values: string[]) => {
    if (!values.length) return Promise.resolve(false);
    return updateUrl({ divisions: values.join(',') }, ['exclude_division', 'event']);
  };

  const handleSelect = (ranges: RangeKeyDict) => {
    if (urlSearch || cite_match) {
      if ((ranges.selection.endDate?.getTime() || 0) - (ranges.selection.startDate?.getTime() || 0) !== 0) {
        updateUrl({
          start_date: format((ranges.selection.startDate as Date), 'yyyy-MM-dd'),
          end_date: format((ranges.selection.endDate as Date), 'yyyy-MM-dd'),
        });
      } else {
        const start = ranges.selection.startDate || (start_date && start_date.length > 2 ? new Date(start_date as string) : new Date());
        const end = ranges.selection.endDate || (end_date && end_date.length > 2 ? new Date(end_date as string) : new Date());
        start.setUTCHours(12, 0, 0, 0);
        end.setUTCHours(12, 0, 0, 0);

        setDateRange((prev) => {
          return {
            ...prev,
            startDate: start,
            endDate: end,
          };
        });
      }
    }
  };

  const resetDate = () => {
    updateUrl({}, ['start_date', 'end_date']);
    setDateRange({
      startDate: new Date(),
      endDate: new Date(),
      key: 'selection',
    });
  };

  const resetSchools = () => {
    if (urlSelectedSchools.length !== schools.length) {
      updateUrl({}, ['exclude_schools']);
    } else {
      updateUrl({ exclude_schools: schools.map((school) => school.name).join(',') });
    }
  };

  const onSearch = async () => {
    if (query.trim()) {
      updateUrl({ search: encodeURI(query.trim()) });
    } else if (query === '') {
      updateUrl({}, ['search']);
    }
  };

  const discard = (reason: 'expired' | 'unavailable') => {
    tracker.current.next();
    selectionId.current += 1;
    context.current = null;
    inflight.current = false;
    setNextPage(null);
    setResults([]);
    setCards({});
    setCardErrors({});
    setSelected(null);
    setLoading(false);
    setFailed(reason);
  };

  const searchRequest = async (ctx: SearchContext, cursor: number) => {
    inflight.current = true;
    setLoading(true);
    try {
      const data = await apiService.search(ctx.text, cursor, { ...ctx.plan.params, snapshot: ctx.snapshot });
      if (!tracker.current.isCurrent(ctx.generation)) return;
      const page = readPage(data, ctx.plan, cursor, ctx.snapshot);
      if (page.results.some((item) => ctx.seen.has(item.occurrence_id || ''))) {
        discard('expired');
        return;
      }
      ctx.snapshot = page.snapshot;
      page.results.forEach((item) => ctx.seen.add(item.occurrence_id || ''));
      setResults((prev) => (cursor ? [...prev, ...page.results] : page.results));
      setNextPage(page.next);
    } catch (error) {
      if (!tracker.current.isCurrent(ctx.generation)) return;
      const code = (error as any).response?.status;
      if (code === 409) discard('expired');
      else if (ctx.plan.active.includes('hsld') && code !== 429) discard('unavailable');
      else {
        setNextPage(null);
        setFailed(code === 429 ? 'busy' : 'error');
      }
    } finally {
      if (tracker.current.isCurrent(ctx.generation)) {
        inflight.current = false;
        setLoading(false);
      }
    }
  };

  const loadMore = async () => {
    const ctx = context.current;
    if (ctx && isCurrent && nextPage !== null && !inflight.current) await searchRequest(ctx, nextPage);
  };

  useEffect(() => {
    if (!router.isReady) return;
    const generation = tracker.current.next();
    const text = safeDecode(String(urlSearch || ''));
    selectionId.current += 1;
    inflight.current = false;
    context.current = null;
    setCurrentRoute(routeKey);
    setQuery(text);
    setCiteSearch(String(cite_match || ''));
    setNextPage(null);
    setResults([]);
    setSelected(null);
    setCards({});
    setCardErrors({});
    setFailed(false);
    setLoading(pending);
    const start = new Date(String(start_date));
    const end = new Date(String(end_date));
    if (Number.isFinite(start.getTime()) && Number.isFinite(end.getTime())) {
      start.setUTCHours(12);
      end.setUTCHours(12);
      setDateRange({ startDate: start, endDate: end, key: 'selection' });
    } else setDateRange({ startDate: new Date(), endDate: new Date(), key: 'selection' });
    if (pending || blocked) return;
    const ctx = {
      generation, text, plan, route: routeKey, seen: new Set<string>(),
    };
    context.current = ctx;
    if (text || cite_match) searchRequest(ctx, 0);
  }, [routeKey, router.isReady]);

  const keyFor = useCallback((result: ScopedResult) => cardKey(routeKey, result), [routeKey]);

  const allowedDivision = (division: string) => plan.active.includes(division)
    || (plan.params.use_personal === 'true' && division === 'personal');

  const getCard = async (result: ScopedResult) => {
    const ctx = context.current;
    if (!ctx || !isCurrent || ctx.route !== routeKey || !allowedDivision(result.division || '')) return;
    const key = keyFor(result);
    const selection = selectionId.current;
    const valid = () => tracker.current.isCurrent(ctx.generation) && selection === selectionId.current;
    try {
      const params = { ...ctx.plan.params, id: result.id, occurrence_id: result.occurrence_id };
      const data = await apiService.getCard(params);
      if (!valid()) return;
      const card = validateCard(data, result);
      if (!card || (card.division || 'personal') !== result.division) discard('expired');
      else setCards({ [key]: { ...card, division: result.division } });
    } catch (e) {
      if (!valid()) return;
      const code = (e as any).response?.status;
      if (code === 404) discard('expired');
      else if (result.event === 'ld' && [403, 503].includes(code)) discard('unavailable');
      else setCardErrors({ [key]: 'Card unavailable. Select it again to retry.' });
    }
  };

  // Use a fragment so opening a card never changes the query or sends the
  // occurrence to the web host. Revalidate the selected occurrence on Back.
  const fragment = router.asPath.split('#')[1] || '';
  const onSelect = (result: ScopedResult) => {
    const hash = new URLSearchParams({
      card: result.id, occurrence: result.occurrence_id || '', division: result.division || '',
    }).toString();
    if (hash === fragment) getCard(result);
    else router.push(`${router.asPath.split('#')[0]}#${hash}`, undefined, { scroll: false });
  };

  useEffect(() => {
    selectionId.current += 1;
    setSelected(null);
    setCards({});
    setCardErrors({});
    if (!isCurrent || !fragment || !context.current || failed) return;
    const link = new URLSearchParams(fragment);
    const id = link.get('card');
    const occurrence = link.get('occurrence');
    const division = link.get('division');
    if (!id || !occurrence || !division || !allowedDivision(division)) return;
    const result: ScopedResult = {
      id, occurrence_id: occurrence, division, tag: '', cite: '', event: division === 'hsld' ? 'ld' : 'policy',
    };
    setSelected({ result, key: keyFor(result) });
    getCard(result);
  }, [fragment, isCurrent, routeKey]);

  const onSideSelect = (sides: SideOption[]) => {
    if (sides.length === 1) {
      updateUrl({ exclude_sides: sideOptions.filter((opt) => !sides.find((side) => side.value === opt.value)).map((opt) => opt.name).join('') });
    } else if (sides.length === 2) {
      updateUrl({}, ['exclude_sides']);
    }
  };

  const onYearSelect = (years: YearOption[]) => {
    if (years.length < yearOptions.length) {
      updateUrl({ exclude_years: yearOptions.filter((opt) => !years.find((div) => div.name === opt.name)).map((opt) => opt.name).join(',') });
    } else {
      updateUrl({}, ['exclude_years']);
    }
  };

  const onSchoolSelect = (s: SchoolOption[]) => {
    if (s.length < schools.length) {
      updateUrl({ exclude_schools: schools.filter((opt) => !s.find((school) => school.name === opt.name)).map((opt) => opt.name).join(',') });
    } else {
      updateUrl({}, ['exclude_schools']);
    }
  };

  const onCiteSearch = (citeSearch: string) => {
    if (citeSearch.length > 0) {
      updateUrl({ cite_match: citeSearch, search: encodeURI(query.trim()) });
    } else {
      updateUrl({}, ['cite_match']);
    }
  };

  const clearConflicts = () => {
    const years = String(exclude_years || '').split(',').filter((year) => year && year !== '26');
    const reset = ['exclude_sides', 'exclude_schools', 'use_personal'];
    if (!years.length) reset.push('exclude_years');
    updateUrl({ exclude_years: years.join(',') }, reset);
  };

  const available = LD_BUILD_ENABLED && serverLd !== false ? all : policy;
  const checkedValues = plan.selected.filter((d) => available.includes(d));

  return (
    <>
      <Head>
        <meta name="referrer" content="no-referrer" />
        <title>Logos: A Debate Search Engine</title>
        <meta name="description" content="Search the wiki for cards" />
        <link rel="icon" href="/favicon.ico" />
      </Head>
      <div className="logo query-logo">
        <Link href="/" passHref><a><h1>Logos</h1></a></Link>
        <StyleSelect />
      </div>
      <div className="query-page">
        <div className="page-row">
          <InputBox
            value={query}
            onChange={setQuery}
            onSearch={onSearch}
            loading={loading}
            onCiteSearch={onCiteSearch}
            onCiteChange={setCiteSearch}
            citeValue={citeSearch}
          />
          <Filters
            divisions={checkedValues}
            available={available}
            onDivisionSelect={choose}
            isLd={plan.selected.length === 1 && plan.selected[0] === 'hsld'}
            selectionRange={dateRange}
            handleSelect={handleSelect}
            resetDate={resetDate}
            onSideSelect={onSideSelect}
            urlValues={{
              sides: urlSelectedSides, year: urlSelectedYears, schools: urlSelectedSchools,
            }}
            onYearSelect={onYearSelect}
            onSchoolSelect={onSchoolSelect}
            schools={schools}
            resetSchools={resetSchools}
          />
        </div>

        {pending && <p className="event-notice" role="status">Checking LD availability…</p>}
        {!pending && plan.incompatible && (
          <p className="event-notice" role="status">
            {plan.active.length ? 'Showing Policy only.' : 'No matching division.'}
            {' '}
            LD covers 2026–27 only. School, side and personal filters apply to Policy.
            <button type="button" onClick={clearConflicts}>Clear conflicting filters</button>
          </p>
        )}
        {!pending && ((!plan.incompatible && (blocked || plan.unavailable)) || failed) && (
          <p className="event-notice" role="alert">
            {!plan.selected.length && 'Invalid division selection.'}
            {plan.unavailable && !failed && (blocked ? 'LD unavailable. No results shown.' : 'LD unavailable. Showing Policy only.')}
            {failed === 'busy' && (results.length ? 'Search is busy. Results are incomplete.' : 'Search is busy. Try again shortly.')}
            {failed === 'unavailable' && 'Search is unavailable. No results shown.'}
            {failed === 'expired' && 'These results have changed. Refresh to see current cards.'}
            {failed === 'error' && 'Search interrupted. Results may be incomplete.'}
            <button type="button"
              onClick={async () => {
                if (fragment) await router.replace(router.asPath.split('#')[0], undefined, { scroll: false });
                if (LD_BUILD_ENABLED) setServerLd(undefined);
                setRetry((n) => n + 1);
              }}
            >Retry
            </button>
            {(blocked || plan.active.includes('hsld')) && <button type="button" onClick={() => choose(policy)}>Search Policy only</button>}
          </p>
        )}
        {isCurrent && (urlSearch || cite_match) && !loading && !failed && !results.length && (
          <p className="event-notice" role="status">No results for this search and filter selection.</p>
        )}
        <div className="page-row search-content">
          <SearchResults
            key={routeKey}
            results={isCurrent ? results : []}
            onSelect={onSelect}
            cards={cards}
            keyFor={keyFor}
            hasMore={nextPage !== null}
            selectedKey={selected?.key}
            loadMore={loadMore}
          />
          <CardDetail
            card={isCurrent && selected ? cards[selected.key] : undefined}
            error={isCurrent && selected ? cardErrors[selected.key] : undefined}
            event={selected?.result.event}
            downloadUrls={selected && selected.result.event === 'policy' && cards[selected.key]?.download_url ? asUrlList(cards[selected.key].download_url) : undefined}
          />
        </div>
      </div>
    </>
  );
};

export default QueryPage;
