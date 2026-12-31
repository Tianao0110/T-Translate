// Under a summary: how many places were left out because they speak to an AI
// (ai/ai-orders.js), what they say, and the way to summarize them after all.
// Colours are inherited: the overlay windows have no theme tokens.

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import './skipped-orders.css';

const SkippedOrders = ({ skipped, onKeep, disabled = false }) => {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  if (!skipped?.length) return null;
  // The selection card closes and drags on its own click handlers.
  const press = (action) => (e) => {
    e.stopPropagation();
    action();
  };
  return (
    <div className="skipped-orders">
      <span>{t('aiActions.skippedOrders', { count: skipped.length })}</span>
      <button onClick={press(() => setOpen(!open))}>{t(open ? 'aiActions.hideSkipped' : 'aiActions.showSkipped')}</button>
      <button onClick={press(onKeep)} disabled={disabled}>{t('aiActions.keepSkipped')}</button>
      {open && <ul>{skipped.map((text, i) => <li key={i}>{text}</li>)}</ul>}
    </div>
  );
};

export default SkippedOrders;
