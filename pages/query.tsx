/* eslint-disable jsx-a11y/anchor-is-valid */
import {
  useState, useEffect, useRef, useCallback,
} from 'react';
import Head from 'next/head';
import { RangeKeyDict } from 'react-date-range';
import { useRouter } from 'next/router';
import { format } from 'date-fns';
import Link from 'next/link';
import mixpanel from 'mixpanel-browser';
import { useSession } from 'next-auth/react';
import StyleSelect from '../components/StyleSelect';
import {
  InputBox, SearchResults, CardDetail, Filters, EventScopeControl,
} from '../components/query';
import * as apiService from '../services/api';
import {
  EventScope, ScopedResult, parseEventParam, isLdBuildEnabled, serverLdFlag, ldGate, decideScope, scopeNeedsLd, mergeUrlParams,
  buildFilterParams, scopeKey, normalizeResults, cardKey, buildCardParams, validateCard, analyticsProps, createRequestTracker, appendPage, safeDecode, asUrlList, UrlKey,
} from '../lib/eventScope';
import {
  SideOption, sideOptions, divisionOptions, DivisionOption, yearOptions, YearOption, SchoolOption,
} from '../lib/constants';

// Next inlines this exact expression at build time.
const LD_BUILD_ENABLED = isLdBuildEnabled(process.env.NEXT_PUBLIC_ISOLATED_LD);

type SearchContext = {
  generation: number;
  query: string;
  scope: EventScope;
  filterParams: Record<string, string | number>;
  scopeKey: string;
};

type Selection = { result: ScopedResult; key: string; scope: EventScope };

const QueryPage = () => {
  const [query, setQuery] = useState(''); // current user input in the search box
  const [citeSearch, setCiteSearch] = useState(''); // current user input in the cite box
  const [results, setResults] = useState<Array<ScopedResult>>([]); // results returned from the search API, filtered to the scope
  const [cards, setCards] = useState<Record<string, any>>({}); // map of card keys (scope|event|id|occurrence) to retrieved cards
  const [cardErrors, setCardErrors] = useState<Record<string, string>>({});
  const [selected, setSelected] = useState<Selection | null>(null);
  const [loading, setLoading] = useState(false);
  const nextPage = useRef<number | null>(null);
  const [failed, setFailed] = useState<false | 'busy' | 'error'>(false);
  const [retry, setRetry] = useState(0);
  const [expired, setExpired] = useState(false);
  const ldSelection = useRef(0);
  // Readiness is independent of Policy responses.
  const [serverLd, setServerLd] = useState<boolean | undefined>(undefined);
  const [blockedScope, setBlockedScope] = useState<EventScope | null>(null);
  const tracker = useRef(createRequestTracker());
  const context = useRef<SearchContext | null>(null);
  const inflightCursor = useRef<number | null>(null);
  const [schools, setSchools] = useState<Array<SchoolOption>>([]); // list of schoools returned from the API
  const router = useRouter();
  const { query: routerQuery } = router;
  const {
    search: urlSearch, start_date, end_date, exclude_sides, exclude_division, exclude_years, exclude_schools, cite_match, use_personal,
  } = routerQuery;
  const scope = parseEventParam(routerQuery.event);
  const gate = ldGate(LD_BUILD_ENABLED, serverLd);
  const decision = decideScope(scope, gate);

  const { data: session, status } = useSession();
  const routeKey = JSON.stringify([scopeKey(buildFilterParams(routerQuery, scope)), urlSearch, status]);
  const [currentRoute, setCurrentRoute] = useState('');
  const incompatible = scope === 'ld' && (!!exclude_sides || !!exclude_schools || !!use_personal
    || String(exclude_division || '').split(',').some((d) => d === 'hspolicy' || d === 'hsld')
    || String(exclude_years || '').split(',').includes('26'));
  const isCurrent = !incompatible && currentRoute === routeKey && decision.action === 'request';

  const excludedSchoolNames = new Set(String(exclude_schools || '').split(','));
  // set the initial value of the filters based on the URL
  const urlSelectedSides = sideOptions.filter((side) => { return !exclude_sides?.includes(side.name); });
  const urlSelectedDivision = divisionOptions.filter((division) => { return !exclude_division?.includes(division.value); });
  const urlSelectedYears = yearOptions.filter((year) => { return !exclude_years?.includes(year.name); });
  const urlSelectedSchools = schools.filter((school) => { return !excludedSchoolNames.has(school.name); });

  const [dateRange, setDateRange] = useState({
    startDate: new Date(),
    endDate: new Date(),
    key: 'selection',
  });

  /**
   * Load the list of schools from the API on page load.
   */
  useEffect(() => {
    apiService.getSchools().then((schools) => {
      const { colleges } = schools;
      setSchools(colleges.map((college: string, i: number) => ({ name: college, id: i })));
    }).catch(() => setSchools([]));
    if (!LD_BUILD_ENABLED) return undefined;
    let active = true;
    apiService.getEvents().then((data) => {
      if (active) setServerLd(serverLdFlag(data));
    }).catch(() => { if (active) setServerLd(false); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!process.env.NEXT_PUBLIC_MIXPANEL_KEY || scopeNeedsLd(parseEventParam(new URLSearchParams(window.location.search).getAll('event')))) return;
    mixpanel.track('Page View', {
      page: 'Home',
    });
  }, []);

  /**
    * Updates the specified fields or remove them from the URL.
    * Will trigger a new search if the query is different from the last query.
    */
  const updateUrl = (params: Partial<Record<UrlKey, string | undefined>>, reset?: string[]) => {
    const query = mergeUrlParams(routerQuery, params, reset);
    router.push({
      pathname: '/query',
      query,
    });
    // LD and All searches are never sent to external analytics
    const props = analyticsProps(query);
    if (process.env.NEXT_PUBLIC_MIXPANEL_KEY && props && scope === 'policy') mixpanel.track('Search', props);
  };

  /**
    * Updates the date range and triggers a new search.
    */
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
    if (query) {
      updateUrl({ search: encodeURI(query.trim()) });
    } else if (query === '') {
      updateUrl({}, ['search']);
    }
  };

  /**
   * Requests one page for the given search context. Responses from a superseded
   * context (new search, filter or scope change, back/forward) are discarded.
   */
  const searchRequest = (ctx: SearchContext, c: number, replaceResults: boolean) => {
    setLoading(true);
    inflightCursor.current = c;
    apiService.search(ctx.query, c, {
      ...ctx.filterParams,
      ...!!(ctx.scope === 'policy' && session && session.accessToken) && { access_token: session.accessToken as string },
    }).then((response) => {
      if (!tracker.current.isCurrent(ctx.generation)) return;
      inflightCursor.current = null;
      const serverFlag = serverLdFlag(response);
      if (ctx.scope === 'ld') setServerLd(serverFlag);
      setLoading(false);

      // fail closed: never display an LD/All response the server did not confirm
      if (scopeNeedsLd(ctx.scope) && (!LD_BUILD_ENABLED || !serverFlag)) {
        setResults([]);
        setBlockedScope(ctx.scope);
        return;
      }

      const { results: page } = normalizeResults(response.results, ctx.scope, routerQuery);
      if (replaceResults) setResults(page);
      else setResults((prev) => appendPage(prev, page));
      nextPage.current = response.cursor > c ? response.cursor : null;
    }).catch((error) => {
      if (!tracker.current.isCurrent(ctx.generation)) return;
      inflightCursor.current = null;
      setLoading(false);
      if (scopeNeedsLd(ctx.scope) && [403, 503].includes(error.response?.status)) {
        setServerLd(false);
      } else {
        setFailed(ctx.scope === 'ld' && error.response?.status === 429 ? 'busy' : 'error');
      }
    });
  };

  const loadMore = async () => {
    const ctx = context.current;
    if (!ctx || decision.action !== 'request' || ctx.scope !== scope || !tracker.current.isCurrent(ctx.generation) || inflightCursor.current !== null) return;
    if ((ctx.query && ctx.query.length > 0) || cite_match) {
      if (nextPage.current !== null) searchRequest(ctx, nextPage.current, false);
    }
  };

  // triggered for any changes in the URL, and when the LD gate resolves
  useEffect(() => {
    if (status === 'loading' || !router.isReady) return;
    const generation = tracker.current.next(); // invalidates any in-flight request
    inflightCursor.current = null;
    const searchText = safeDecode(urlSearch as string || '');
    const hasSearch = (urlSearch && urlSearch.length > 0) || cite_match;

    setQuery(searchText);
    setCiteSearch(cite_match as string || '');
    nextPage.current = null;
    setFailed(false);
    setExpired(false);
    setSelected(null);
    setResults([]);
    setCards({});
    setCardErrors({});
    setCurrentRoute(routeKey);

    // update the date range based on changes to the URL
    if (start_date && end_date && Number.isFinite(Date.parse(String(start_date))) && Number.isFinite(Date.parse(String(end_date)))) {
      const start = new Date(start_date as string);
      const end = new Date(end_date as string);
      start.setUTCHours(12, 0, 0, 0);
      end.setUTCHours(12, 0, 0, 0);

      setDateRange((prev) => {
        return {
          ...prev,
          startDate: start,
          endDate: end,
        };
      });
    } else {
      setDateRange({ startDate: new Date(), endDate: new Date(), key: 'selection' });
    }

    if (decision.action !== 'request') {
      context.current = null;
      setSelected(null);
      setResults([]);
      setLoading(decision.action === 'wait' && !!hasSearch);
      setBlockedScope(decision.action === 'blocked' ? decision.requested : null);
      return;
    }

    setBlockedScope(null);
    const filterParams = buildFilterParams(routerQuery, scope);
    const ctx: SearchContext = {
      generation, query: searchText, scope, filterParams, scopeKey: scopeKey(filterParams),
    };
    context.current = ctx;
    if (incompatible) {
      context.current = null;
      setLoading(false);
      return;
    }
    if (hasSearch) {
      searchRequest(ctx, 0, true);
    } else {
      setResults([]);
      setLoading(false);
    }
  }, [routeKey, router.isReady, decision.action, incompatible, retry]);

  const keyFor = useCallback((result: ScopedResult) => cardKey(context.current?.scopeKey || '', result), [results]);

  const getCard = async (result: ScopedResult) => {
    const ctx = context.current;
    if (!ctx || decision.action !== 'request' || ctx.scope !== scope || result.event !== ctx.scope) return;
    const key = cardKey(ctx.scopeKey, result);
    if (result.event === 'policy' && cards[key]) return;
    // an LD card is only fetched while LD is enabled, and only by occurrence
    if (result.event === 'ld' && (gate !== 'enabled' || !result.occurrence_id)) return;
    const selection = ldSelection.current;
    const valid = () => tracker.current.isCurrent(ctx.generation)
      && (result.event === 'policy' || selection === ldSelection.current);
    try {
      const data = await apiService.getCard(buildCardParams(result, ctx.filterParams));
      if (!valid()) return;
      const card = validateCard(data, result);
      if (card) {
        setCards((c) => ({ ...c, [key]: card }));
      } else {
        if (result.event === 'ld' && !serverLdFlag(data)) setServerLd(false);
        setCardErrors((e) => ({ ...e, [key]: 'This card could not be loaded for the selected event.' }));
      }
    } catch (e) {
      if (!valid()) return;
      const statusCode = (e as any).response?.status;
      if (result.event === 'ld' && statusCode === 404) {
        // A withdrawn document may have multiple results. Discard this entire snapshot.
        tracker.current.next();
        context.current = null;
        nextPage.current = null;
        inflightCursor.current = null;
        setResults([]);
        setCards({});
        setCardErrors({});
        setSelected(null);
        setLoading(false);
        setFailed(false);
        setExpired(true);
        return;
      }
      if (result.event === 'ld' && [403, 503].includes(statusCode)) setServerLd(false);
      setCardErrors((errors) => ({ ...errors, [key]: 'This card could not be loaded.' }));
    }
  };

  const onSelect = (result: ScopedResult) => {
    const ctx = context.current;
    if (!ctx || decision.action !== 'request' || ctx.scope !== scope || result.event !== ctx.scope) return;
    const key = cardKey(ctx.scopeKey, result);
    if (result.event === 'ld') {
      ldSelection.current += 1;
      setCards({});
      setCardErrors((prev) => ({ ...prev, [key]: '' }));
    }
    setSelected({ result, key, scope: ctx.scope });
  };

  useEffect(() => {
    if (selected) {
      getCard(selected.result);
    }
  }, [selected]);

  const onEventSelect = (next: EventScope) => {
    if (next === 'policy') updateUrl({}, ['event']);
    else updateUrl({ event: next }, ['exclude_sides', 'exclude_schools', 'exclude_division', 'exclude_years', 'use_personal']);
  };

  const onSideSelect = (sides: SideOption[]) => {
    if (sides.length === 1) {
      updateUrl({ exclude_sides: sideOptions.filter((opt) => !sides.find((side) => side.value === opt.value)).map((opt) => opt.name).join('') });
    } else if (sides.length === 2) {
      updateUrl({}, ['exclude_sides']);
    }
  };

  const onDivisionSelect = (divisions: DivisionOption[]) => {
    if (divisions.length < divisionOptions.length) {
      updateUrl({ exclude_division: divisionOptions.filter((opt) => !divisions.find((div) => div.value === opt.value)).map((opt) => opt.value).join(',') });
    } else {
      updateUrl({}, ['exclude_division']);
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
      updateUrl({ cite_match: citeSearch, search: query });
    } else {
      updateUrl({}, ['cite_match']);
    }
  };

  const togglePersonal = () => {
    if (use_personal === 'true') {
      updateUrl({ }, ['use_personal']);
    } else {
      updateUrl({ use_personal: 'true' });
    }
  };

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
            isLd={scope === 'ld'}
            selectionRange={dateRange}
            handleSelect={handleSelect}
            resetDate={resetDate}
            onSideSelect={onSideSelect}
            urlValues={{
              sides: urlSelectedSides, division: urlSelectedDivision, year: urlSelectedYears, schools: urlSelectedSchools,
            }}
            onDivisionSelect={onDivisionSelect}
            onYearSelect={onYearSelect}
            onSchoolSelect={onSchoolSelect}
            schools={schools}
            resetSchools={resetSchools}
            togglePersonal={togglePersonal}
          />
        </div>

        {LD_BUILD_ENABLED && gate === 'enabled' && (
          <EventScopeControl value={scope} onChange={onEventSelect} />
        )}
        {scope === 'ld' && decision.action === 'request' && (
          <p className="event-notice">High school LD · December 15, 2026 snapshot · Side and school unavailable</p>
        )}
        {scopeNeedsLd(scope) && decision.action === 'wait' && (
          <p className="event-notice">Checking LD availability…</p>
        )}
        {(decision.action === 'blocked' || blockedScope) && (
          <p className="event-notice" role="alert">
            {(blockedScope || scope) === 'ld' ? 'LD' : 'All-event'} search isn&apos;t available right now. No results are shown.
            <button type="button" onClick={() => onEventSelect('policy')}>Search policy only</button>
          </p>
        )}

        {incompatible && decision.action === 'request' && (
          <p className="event-notice" role="alert">
            These filters are unavailable for high school LD in 2026–27.
            <button type="button" onClick={() => onEventSelect('ld')}>Clear incompatible filters</button>
          </p>
        )}
        {failed && (
          <p className="event-notice" role="alert">
            {failed === 'busy' ? 'LD search is busy. Try again in a few seconds.' : 'Search failed.'}
            {' '}
            <button type="button" onClick={() => setRetry((n) => n + 1)}>Retry</button>
          </p>
        )}
        {isCurrent && expired && (
          <p className="event-notice" role="alert">
            This LD card is no longer available. <button type="button" onClick={() => setRetry((n) => n + 1)}>Refresh results</button>
          </p>
        )}
        {isCurrent && urlSearch && !loading && !failed && !expired && !results.length && (
          <p className="event-notice" role="status">No results for this search and filter selection.</p>
        )}
        <div className="page-row search-content">
          <SearchResults
            key={routeKey}
            results={isCurrent ? results : []}
            onSelect={onSelect}
            cards={cards}
            keyFor={keyFor}
            getCard={getCard}
            loadMore={loadMore}
            showBadges={LD_BUILD_ENABLED && gate === 'enabled'}
          />
          <CardDetail
            card={isCurrent && selected ? cards[selected.key] : undefined}
            error={isCurrent && selected ? cardErrors[selected.key] : undefined}
            event={selected?.result.event}
            showBadge={LD_BUILD_ENABLED && gate === 'enabled'}
            downloadUrls={selected && selected.result.event === 'policy' && selected.result.download_url ? asUrlList(selected.result.download_url) : undefined}
          />
        </div>
      </div>
    </>
  );
};

export default QueryPage;
