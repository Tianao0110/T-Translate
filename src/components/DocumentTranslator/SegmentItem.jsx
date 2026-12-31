// One paragraph of the document: its source, translation, actions and note.

import React, { useState, useRef } from 'react';
import {
  X, RotateCcw, AlertCircle, CheckCircle, Clock, Loader, SkipForward, RefreshCw,
  Edit3, Check, Copy, Crosshair, EyeOff, Languages
} from 'lucide-react';
import HighlightText from '../shared/HighlightText.jsx';
import AiBadge from '../shared/AiBadge.jsx';
import { isWithheld } from '../../document/document-parser.js';
import { STATUS } from './segment-status.js';

// Placeholder bars shown while a segment translates, sized by its source.
const skeletonLines = (text = '') => (text.length < 40 ? 1 : text.length < 160 ? 2 : 3);

const SegmentItem = React.memo(({ segment, displayStyle, onRetry, onRetranslate, onEdit, onCopy, searchQuery, termMarks, onTermClick, t,
  onExplain, aiNote, noteFolded, aiRunning, canExplain, onLocate, onShowHidden }) => {
  const [isEditing, setIsEditing] = useState(false);
  const [editText, setEditText] = useState('');
  const editRef = useRef(null);

  const statusIcon = {
    [STATUS.PENDING]: <Clock size={14} className="status-icon pending" />,
    [STATUS.TRANSLATING]: <Loader size={14} className="status-icon translating" />,
    [STATUS.COMPLETED]: <CheckCircle size={14} className="status-icon completed" />,
    [STATUS.ERROR]: <AlertCircle size={14} className="status-icon error" />,
    [STATUS.SKIPPED]: <SkipForward size={14} className="status-icon skipped" />,
  };

  const isSubtitle = segment.type === 'subtitle';

  const startEdit = () => {
    setEditText(segment.translated || '');
    setIsEditing(true);
    setTimeout(() => editRef.current?.focus(), 50);
  };
  const saveEdit = () => {
    if (editText.trim() !== (segment.translated || '')) onEdit(segment.id, editText.trim());
    setIsEditing(false);
  };
  const cancelEdit = () => { setIsEditing(false); setEditText(''); };

  return (
    <div 
      className={`segment-item ${segment.status} ${displayStyle} ${segment.edited ? 'edited' : ''}`}
      data-segment-id={segment.id}
    >
      {/* index + status */}
      <div className="segment-header">
        <span className="segment-index">#{segment.id + 1}</span>
        {statusIcon[segment.status]}
        {segment.edited && <span className="edited-badge" title={t('documentTranslator.segment.edited')}><Edit3 size={11} /></span>}
        {segment.status === STATUS.SKIPPED && segment.filterReason && (
          <span className="skip-reason">{segment.filterReason}</span>
        )}
        {segment.hidden && !isWithheld(segment) && (
          <span className="skip-reason"><EyeOff size={11} /> {t('docParser.hiddenText')}</span>
        )}
        {segment.status === STATUS.COMPLETED && segment.suspect && !segment.edited && (
          <span className="suspect-reason" title={t('documentTranslator.segment.suspectHint')}>{t('documentTranslator.segment.suspect')}</span>
        )}
        {isSubtitle && <span className="timecode">{segment.timecode}</span>}
        
        {/* per-segment actions */}
        <div className="segment-actions">
          {isWithheld(segment) && (
            <button className="seg-btn" onClick={() => onShowHidden(segment.id)} title={t('documentTranslator.hidden.translate')}>
              <Languages size={12} />
            </button>
          )}
          {segment.status === STATUS.ERROR && (
            <button className="seg-btn" onClick={() => onRetry(segment.id)} title={t('documentTranslator.actions.retry')}>
              <RotateCcw size={12} />
            </button>
          )}
          {segment.status === STATUS.COMPLETED && (
            <>
              <button className="seg-btn" onClick={() => onRetranslate(segment.id)} title={t('documentTranslator.segment.retranslate')}>
                <RefreshCw size={12} />
              </button>
              <button className="seg-btn" onClick={startEdit} title={t('documentTranslator.segment.edit')}>
                <Edit3 size={12} />
              </button>
              <button className="seg-btn" onClick={() => onCopy(segment.translated)} title={t('documentTranslator.segment.copy')}>
                <Copy size={12} />
              </button>

            </>
          )}
          {/* Outside the status branches: an explanation is built from the
              source paragraph. */}
          {canExplain && segment.status !== STATUS.SKIPPED && (
            <button
              className={`seg-btn ${aiNote && !noteFolded ? 'has-note' : ''}`}
              onClick={() => onExplain(segment)}
              disabled={aiRunning}
              title={t('documentTranslator.segment.explain', '讲解这一段')}
            >
              {aiRunning ? <Loader size={12} className="spinning" /> : <AiBadge size={12} />}
            </button>
          )}
          {onLocate && segment.loc?.length > 0 && (
            <button className="seg-btn" onClick={() => onLocate(segment)} title={t('documentTranslator.segment.locate')}>
              <Crosshair size={12} />
            </button>
          )}
        </div>
      </div>

      {/* source */}
      <div className="segment-original">
        <HighlightText
          text={segment.original}
          search={searchQuery}
          terms={termMarks?.sources}
          onTermClick={onTermClick}
        />
      </div>

      {/* translation */}
      {segment.status !== STATUS.SKIPPED && (
        <div className={`segment-translated ${segment.status}`}>
          {segment.status === STATUS.TRANSLATING && (
            <span className="translating-skeleton" role="status" aria-label={t('documentTranslator.status.translating')}>
              {Array.from({ length: skeletonLines(segment.original) }, (_, i) => <span key={i} />)}
            </span>
          )}
          {segment.status === STATUS.COMPLETED && !isEditing && (
            <span onDoubleClick={startEdit} className="translated-text">
              <HighlightText
                text={segment.translated}
                search={searchQuery}
                terms={termMarks?.targets}
                onTermClick={onTermClick}
              />
            </span>
          )}
          {segment.status === STATUS.COMPLETED && isEditing && (
            <div className="edit-area">
              <textarea
                ref={editRef}
                value={editText}
                onChange={e => setEditText(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter' && e.ctrlKey) saveEdit(); if (e.key === 'Escape') cancelEdit(); }}
                className="edit-textarea"
                rows={Math.max(2, editText.split('\n').length)}
              />
              <div className="edit-actions">
                <button className="edit-btn save" onClick={saveEdit} title="Ctrl+Enter">
                  <Check size={12} /> {t('documentTranslator.segment.save')}
                </button>
                <button className="edit-btn cancel" onClick={cancelEdit} title="Esc">
                  <X size={12} /> {t('documentTranslator.segment.cancel')}
                </button>
              </div>
            </div>
          )}
          {segment.status === STATUS.ERROR && (
            <span className="error-hint">
              <AlertCircle size={14} /> {segment.error || t('documentTranslator.status.failed')}
            </span>
          )}
          {segment.status === STATUS.PENDING && (
            <span className="pending-hint">{t('documentTranslator.status.pending')}</span>
          )}
        </div>
      )}

      {/* Last, below the source and the translation. */}
      {aiNote && !noteFolded && (
        <div className="segment-ai-note">
          <div className="segment-ai-label">
            <AiBadge size={11} />
            {t('aiActions.explain.name')}
          </div>
          <div className="segment-ai-body">{aiNote}</div>
        </div>
      )}
    </div>
  );
});

export default SegmentItem;
