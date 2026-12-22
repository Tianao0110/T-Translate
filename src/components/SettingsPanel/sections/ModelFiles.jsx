// A hand-placed model of two files (the model and its encoder): the badge, a
// line per file and the download links. Used by the listen page's
// high-accuracy models and the OCR page's vision model; `prefix` is the i18n
// namespace holding part / state / link texts.

import { useTranslation } from 'react-i18next';
import { AlertTriangle, ExternalLink } from 'lucide-react';

// `text` names the badge for each status: { ready, mismatch, partial, missing }.
export const ModelBadge = ({ status, text }) => {
  if (status === 'ready') return <span className="engine-badge installed">{text.ready}</span>;
  if (status === 'mismatch') {
    return (
      <span className="engine-badge error">
        <AlertTriangle size={11} style={{ marginRight: 3 }} />
        {text.mismatch}
      </span>
    );
  }
  return <span className="engine-badge download">{status === 'partial' ? text.partial : text.missing}</span>;
};

export const ModelFileLines = ({ files, prefix }) => {
  const { t } = useTranslation();
  return (files || []).map((f) => (
    <p className="engine-meta" key={f.part}>
      {t(`${prefix}.part.${f.part}`)}: {f.file} · {t(`${prefix}.state.${f.status}`)}
    </p>
  ));
};

export const ModelLinks = ({ source, prefix }) => {
  const { t } = useTranslation();
  const links = [
    ['linkModel', source.url],
    ['linkEncoder', source.mmproj?.url],
    ['mirrorModel', source.mirror],
    ['mirrorEncoder', source.mmproj?.mirror],
  ].filter(([, url]) => url);
  return (
    <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', marginTop: 6 }}>
      {links.map(([key, url]) => (
        <button key={key} className="link-button" onClick={() => window.electron?.shell?.openExternal?.(url)}>
          <ExternalLink size={14} /> {t(`${prefix}.${key}`)}
        </button>
      ))}
    </div>
  );
};
