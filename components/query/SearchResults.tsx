/* eslint-disable react/no-danger */
/* eslint-disable no-nested-ternary */
import {
  useRef, useEffect,
} from 'react';
import {
  InfiniteLoader, AutoSizer, List, CellMeasurerCache, ListRowRenderer, CellMeasurer,
} from 'react-virtualized';
import useWindowSize from '../../lib/useWindowSize';
import { ldDownloadUrl, ScopedResult } from '../../lib/eventScope';
import { generateStyledCite } from '../../lib/utils';
import DownloadLink from '../DownloadLink';
import styles from './styles.module.scss';

type SearchResultsProps = {
  results: Array<ScopedResult>;
  onSelect: (result: ScopedResult) => void;
  cards: Record<string, any>;
  keyFor: (result: ScopedResult) => string;
  loadMore: () => Promise<any>;
  selectedKey?: string;
  hasMore: boolean;
};

const SearchResults = ({
  results, onSelect, cards, keyFor, loadMore, selectedKey, hasMore,
}: SearchResultsProps) => {
  const { width } = useWindowSize();
  const cache = useRef(new CellMeasurerCache({
    fixedWidth: true,
    defaultWidth: width * 0.35, // this is linked to a hardcoded value in the CSS
    defaultHeight: 80,
  }));
  const loader = useRef<InfiniteLoader>(null);
  useEffect(() => {
    if (loader.current) {
      loader.current.resetLoadMoreRowsCache();
    }
  }, [cards]);

  useEffect(() => {
    loader.current?.resetLoadMoreRowsCache();
    cache.current.clearAll();
  }, [results[0], width]);

  const rowRenderer: ListRowRenderer = ({
    index, parent, key: rowKey, style,
  }) => {
    const result = results[index];

    const key = keyFor(result);
    const card = cards[key];
    const download = result.event === 'ld'
      ? ldDownloadUrl(card ? card.download_url : result.download_url, result.year) : result.download_url;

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
          aria-pressed={selectedKey === key}
          role="button"
          tabIndex={0}
          onClick={(e) => {
            if (result.event === 'ld' && (e.target as Element).closest('a')) return;
            onClick();
          }}
          onKeyDown={(e) => {
            if (e.target === e.currentTarget && ['Enter', ' '].includes(e.key)) {
              e.preventDefault();
              onClick();
            }
          }}
          style={style}
        >
          <div className={styles.tag}>{/\d/.test(result.cite) ? result.tag : `${result.tag} ${result.cite}`}</div>
          <div className={styles.cite}
            dangerouslySetInnerHTML={{
              __html: (/\d/.test(result.cite) ? generateStyledCite(result.cite, result.cite_emphasis, 11)
                : generateStyledCite(card?.body.find((p: string) => /\d/.test(p)))),
            }}
          />
          <DownloadLink url={download} />
        </div>
      </CellMeasurer>
    );
  };

  return (
    <div className={styles.results}>
      <InfiniteLoader
        isRowLoaded={(i) => !!results[i.index]}
        loadMoreRows={loadMore}
        rowCount={results.length + (hasMore ? 1 : 0)}
        ref={loader}
        threshold={2}
      >
        {({ onRowsRendered, registerChild }) => (
          <AutoSizer>
            {({ width, height }) => (
              <List
                rowCount={results.length}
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
