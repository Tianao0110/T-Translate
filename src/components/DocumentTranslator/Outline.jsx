// The document's headings beside its paragraphs: docked, or folded to a rail
// that floats them out on hover.

import { useState, useRef, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { BookOpen, ChevronDown, ChevronRight, ChevronsLeft, ChevronsRight } from 'lucide-react';

// Whether the outline sits collapsed to its rail; a per-machine view choice.
const OUTLINE_COLLAPSED_KEY = 'documentOutlineCollapsed';
function readOutlineCollapsed() {
  try { return localStorage.getItem(OUTLINE_COLLAPSED_KEY) === '1'; } catch { return false; }
}
function writeOutlineCollapsed(value) {
  try { localStorage.setItem(OUTLINE_COLLAPSED_KEY, value ? '1' : '0'); } catch { /* localStorage unavailable */ }
}
// Hover delays for the floating outline: a pointer passing over the rail
// does not open it, and moving from the rail onto it does not close it.
const OUTLINE_OPEN_DELAY_MS = 200;
const OUTLINE_CLOSE_DELAY_MS = 250;

const OutlineItem = ({ item, onNavigate, level = 0 }) => {
  const [expanded, setExpanded] = useState(true);
  const hasChildren = item.children && item.children.length > 0;
  
  return (
    <div className="outline-item" style={level > 0 ? { paddingLeft: 12, paddingRight: 0 } : undefined}>
      <div
        className="outline-item-header"
        onClick={() => onNavigate(item.segmentId)}
      >
        {hasChildren ? (
          <button
            className="outline-toggle"
            onClick={(e) => { e.stopPropagation(); setExpanded(!expanded); }}
          >
            {expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
          </button>
        ) : (
          <span className="outline-toggle-spacer" aria-hidden="true" />
        )}
        <span className={`outline-text level-${item.level}`}>
          {item.text}
        </span>
      </div>
      {hasChildren && expanded && (
        <div className="outline-children">
          {item.children.map((child, idx) => (
            <OutlineItem 
              key={idx} 
              item={child} 
              onNavigate={onNavigate}
              level={level + 1}
            />
          ))}
        </div>
      )}
    </div>
  );
};

const Outline = ({ items, onNavigate }) => {
  const { t } = useTranslation();
  const [collapsed, setCollapsed] = useState(readOutlineCollapsed);
  const [floating, setFloating] = useState(false);
  const hoverTimer = useRef(null);
  useEffect(() => () => clearTimeout(hoverTimer.current), []);

  const fold = (next) => {
    clearTimeout(hoverTimer.current);
    setFloating(false);
    setCollapsed(next);
    writeOutlineCollapsed(next);
  };
  const hover = (open) => {
    clearTimeout(hoverTimer.current);
    hoverTimer.current = setTimeout(
      () => setFloating(open),
      open ? OUTLINE_OPEN_DELAY_MS : OUTLINE_CLOSE_DELAY_MS
    );
  };

  const tree = (navigate) => (
    <div className="outline-tree">
      {items.map((item, idx) => <OutlineItem key={idx} item={item} onNavigate={navigate} />)}
    </div>
  );

  if (!collapsed) {
    return (
      <div className="dt-outline">
        <div className="outline-header">
          <BookOpen size={14} />
          <span>{t('documentTranslator.outline.title')}</span>
          <button
            className="outline-fold-btn"
            onClick={() => fold(true)}
            title={t('documentTranslator.outline.collapse')}
          >
            <ChevronsLeft size={14} />
          </button>
        </div>
        {tree(onNavigate)}
      </div>
    );
  }

  return (
    <div className="dt-outline-dock" onMouseEnter={() => hover(true)} onMouseLeave={() => hover(false)}>
      <div className="dt-outline-rail">
        <button
          className="outline-fold-btn"
          onClick={() => fold(false)}
          title={t('documentTranslator.outline.expand')}
        >
          <ChevronsRight size={14} />
        </button>
        <span className="dt-outline-rail-label">{t('documentTranslator.outline.title')}</span>
      </div>
      {floating && (
        <div className="dt-outline dt-outline-float">
          <div className="outline-header">
            <BookOpen size={14} />
            <span>{t('documentTranslator.outline.title')}</span>
          </div>
          {tree((id) => { setFloating(false); onNavigate(id); })}
        </div>
      )}
    </div>
  );
};

export default Outline;
