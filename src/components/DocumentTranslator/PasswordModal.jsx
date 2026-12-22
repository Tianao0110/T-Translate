// Asks for the password of an encrypted PDF.

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Key, Lock } from 'lucide-react';

const PasswordModal = ({ filename, onSubmit, onCancel }) => {
  const { t } = useTranslation();
  const [password, setPassword] = useState('');
  const submit = () => { if (password) onSubmit(password); };

  return (
    <div className="password-modal-overlay" onClick={onCancel}>
      <div className="password-modal" onClick={e => e.stopPropagation()}>
        <div className="password-modal-header">
          <Lock size={24} />
          <h3>{t('documentTranslator.password.title')}</h3>
        </div>
        {/* Filename is attacker-controlled: rendered as a React child,
            never through dangerouslySetInnerHTML. */}
        <p className="password-modal-desc">
          {t('documentTranslator.password.descBefore')}
          <strong>{filename}</strong>
          {t('documentTranslator.password.descAfter')}
        </p>
        <div className="password-input-group">
          <Key size={18} />
          <input
            type="password"
            placeholder={t('documentTranslator.password.placeholder')}
            value={password}
            onChange={e => setPassword(e.target.value)}
            onKeyDown={e => e.key === 'Enter' && submit()}
            autoFocus
          />
        </div>
        <div className="password-modal-actions">
          <button className="btn-secondary" onClick={onCancel}>
            {t('documentTranslator.password.cancel')}
          </button>
          <button 
            className="btn-primary" 
            onClick={submit}
            disabled={!password}
          >
            {t('documentTranslator.password.confirm')}
          </button>
        </div>
      </div>
    </div>
  );
};

export default PasswordModal;
