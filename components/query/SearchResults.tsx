/* eslint-disable react/no-danger */
/* eslint-disable no-nested-ternary */
/* eslint-disable @typescript-eslint/no-var-requires */
import {
  useState, useRef, useEffect, useMemo,
} from 'react';
import {
  InfiniteLoader, AutoSizer, List, CellMeasurerCache, ListRowRenderer, CellMeasurer,
} from 'react-virtualized';
import useWindowSize from '../../lib/useWindowSize';
import { mergeDuplicateResults, eventLabel, ScopedResult } from '../../lib/eventScope';
import { generateStyledCite } from '../../lib/utils';
import DownloadLink from '../DownloadLink';
import styles from './styles.module.scss';

const stringSimilarity = require('string-similarity');

type SearchResultsProps = {
  results: Array<ScopedResult>;
  onSelect: (result: ScopedResult) => void;
  cards: Record<string, any>;
  keyFor: (result: ScopedResult) => string;
  getCard: (result: ScopedResult) => Promise<void>;
  loadMore: () => Promise<any>;
  showBadges: boolean;
};

const SearchResults = ({
  results, onSelect, cards, keyFor, getCard, loadMore, showBadges,
}: SearchResultsProps) => {
  const { width } = useWindowSize();
  const cache = useRef(new CellMeasurerCache({
    fixedWidth: true,
    defaultWidth: width * 0.35, // this is linked to a hardcoded value in the CSS
    defaultHeight: 80,
  }));
  const loader = useRef<InfiniteLoader>(null);
  const [requested, setRequested] = useState<Record<string, any>>({});

  // filter the list by string similarity to avoid showing duplicate cards
  // successive cards with a combined tag + cite similarity of 0.95 or greater compared with any other previous card
  // of the same event will not be shown in the final set of search results
  const filteredResults = useMemo<Array<ScopedResult>>(() => {
    return mergeDuplicateResults(results, stringSimilarity.compareTwoStrings);
  }, [results]);

  useEffect(() => {
    if (loader.current) {
      loader.current.resetLoadMoreRowsCache();
    }
  }, [cards]);

  useEffect(() => {
    loader.current?.resetLoadMoreRowsCache();
    cache.current.clearAll();
  }, [results[0], width, filteredResults]);

  const rowRenderer: ListRowRenderer = ({
    index, parent, key: rowKey, style,
  }) => {
    const result = filteredResults[index];

    // largely deprecated
    // in previous versions of the app, this would load the first couple lines of the card body early
    // if the tag was cut off early and the cite didn't contain cite info
    const key = keyFor(result);
    if (result.event === 'policy' && !cards[key] && !/\d/.test(result.cite) && !requested[key]) {
      getCard(result).then(() => {
        cache.current.clear(index, 0);
      });
      setRequested((prev) => ({ ...prev, [key]: true }));
    }

    const card = cards[key];

    const onClick = () => {
      onSelect(result);
    };

    return (
      <CellMeasurer
        key={rowKey}
        cache={cache.current}
        parent={parent}
        columnIndex={0}
        rowIndex={index}
      >
        <div key={key}
          className={styles.result}
          role="button"
          tabIndex={0}
          onClick={onClick}
          onKeyDown={(e) => {
            if (e.target === e.currentTarget && ['Enter', ' '].includes(e.key)) {
              e.preventDefault();
              onClick();
            }
          }}
          style={style}
        >
          {showBadges && <span className={`${styles.badge} ${styles[`badge-${result.event}`]}`}>{eventLabel(result.event)}</span>}
          <div className={styles.tag}>{/\d/.test(result.cite) ? result.tag : `${result.tag} ${result.cite}`}</div>
          <div className={styles.cite}
            dangerouslySetInnerHTML={{
              __html: (/\d/.test(result.cite) ? generateStyledCite(result.cite, result.cite_emphasis, 11)
                : generateStyledCite(card?.body.find((p: string) => /\d/.test(p)))),
            }}
          />
          {result.event === 'policy' && <DownloadLink url={result.download_url} />}
        </div>
      </CellMeasurer>
    );
  };

  return (
    <div className={styles.results}>
      <InfiniteLoader
        isRowLoaded={(i) => !!filteredResults[i.index]}
        loadMoreRows={loadMore}
        rowCount={10000000}
        ref={loader}
        threshold={2}
      >
        {({ onRowsRendered, registerChild }) => (
          <AutoSizer>
            {({ width, height }) => (
              <List
                rowCount={filteredResults.length}
                width={width}
                height={height}
                rowHeight={cache.current.rowHeight}
                rowRenderer={rowRenderer}
                deferredMeasurementCache={cache.current}
                overscanRowCount={10}
                onRowsRendered={onRowsRendered}
                ref={(el) => {
                  registerChild(el);
                }}
              />
            )}
          </AutoSizer>
        )}
      </InfiniteLoader>
    </div>
  );
};

export default SearchResults;
