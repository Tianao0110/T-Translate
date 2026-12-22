// The search row under the header (state in use-document-search.js).

import { useTranslation } from 'react-i18next';
import { ChevronDown, ChevronUp } from 'lucide-react';

const SearchBar = ({ search }) => {
  const { t } = useTranslation();
  return (
    <div className="dt-search-bar">
      <div className="search-row">
        <input type="text" placeholder={t('documentTranslator.search.searchPlaceholder')} value={search.query}
          onChange={e => search.setQuery(e.target.value)} autoFocus className="search-input"
          onKeyDown={e => { if (e.key === 'Enter') search.navigate(e.shiftKey ? 'prev' : 'next'); }}
        />
        {search.query && (
          <span className="search-count">
            {search.matchCount === 0
              ? `0 ${t('documentTranslator.search.matches')}`
              : search.matchIndex < 0
                ? `${search.matchCount} ${t('documentTranslator.search.matches')}`
                : `${search.matchIndex + 1}/${search.matchCount}`}
          </span>
        )}
        <button className="search-nav-btn" onClick={() => search.navigate('prev')} disabled={search.matchCount === 0} title={t('documentTranslator.search.prev')}>
          <ChevronUp size={14} />
        </button>
        <button className="search-nav-btn" onClick={() => search.navigate('next')} disabled={search.matchCount === 0} title={t('documentTranslator.search.next')}>
          <ChevronDown size={14} />
        </button>
      </div>
    </div>
  );
};

export default SearchBar;
