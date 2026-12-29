// The corner card "you have a graphics card, use it": asked once, answered in
// place. When to ask is the main process's call (electron/policy/gpu-offer.js);
// turning the switch on self-tests every engine there (electron/ipc/gpu.js).

import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Zap, Loader2, CheckCircle, AlertCircle, X } from 'lucide-react';
import Leaving from '../shared/Leaving.jsx';
import './gpu-offer.css';

const HINT_ID = 'gpuOffer';
const DONE_SHOWN_MS = 6000;

export default function GpuOffer({ onboarding }) {
  const { t } = useTranslation();
  const [card, setCard] = useState('');
  const [step, setStep] = useState(null); // null | offer | testing | done | failed | closed
  const [detail, setDetail] = useState('');

  const mayAsk = onboarding.loaded && !onboarding.showWelcome && !onboarding.hintSeen(HINT_ID);

  // The first request on the built-in model is when the card list is known.
  useEffect(() => {
    if (!mayAsk || step) return undefined;
    let gone = false;
    const look = async () => {
      const offer = (await window.electron?.gpu?.status?.().catch(() => null))?.offer;
      if (gone || !offer) return;
      setCard(offer.card);
      setStep('offer');
    };
    look();
    const off = window.electron?.tengine?.onEvent?.((evt) => {
      if (evt?.engine === 'llm' && evt.kind === 'request') look();
    });
    return () => { gone = true; off?.(); };
  }, [mayAsk, step]);

  const close = useCallback(() => {
    onboarding.dismissHint(HINT_ID);
    setStep('closed');
  }, [onboarding]);

  useEffect(() => {
    if (step !== 'done') return undefined;
    const timer = setTimeout(close, DONE_SHOWN_MS);
    return () => clearTimeout(timer);
  }, [step, close]);

  const turnOn = async () => {
    setStep('testing');
    const result = await window.electron.gpu.setEnabled(true).catch(() => null);
    window.dispatchEvent(new Event('gpu-switched'));
    const model = result?.engines?.find((e) => e.id === 'llm')?.state;
    if (model?.ok) {
      setDetail(model.tokPerSec ? t('gpuOffer.speed', { n: Math.round(model.tokPerSec) }) : '');
      setStep('done');
    } else {
      setDetail(model?.fallback || '');
      setStep('failed');
    }
  };

  const HEAD = {
    offer: [<Zap size={16} />, t('gpuOffer.title')],
    testing: [<Loader2 size={16} className="spinning" />, t('gpuOffer.testing')],
    done: [<CheckCircle size={16} />, t('gpuOffer.done')],
    failed: [<AlertCircle size={16} />, t('gpuOffer.failed')],
  };

  return (
    <Leaving>
      {step && step !== 'closed' && (
        <div className={`gpu-offer ${step}`} role="status">
          <div className="gpu-offer-head">
            {HEAD[step][0]}
            <span>{HEAD[step][1]}</span>
            {(step === 'done' || step === 'failed') && (
              <button className="gpu-offer-close" onClick={close} title={t('gpuOffer.close')}><X size={14} /></button>
            )}
          </div>
          {step === 'offer' && <p>{t('gpuOffer.body', { card })}</p>}
          {step === 'testing' && <p>{t('gpuOffer.wait')}</p>}
          {detail && (step === 'done' || step === 'failed') && <p>{detail}</p>}
          {step === 'offer' && (
            <div className="gpu-offer-actions">
              <button className="gpu-offer-no" onClick={close}>{t('gpuOffer.no')}</button>
              <button className="gpu-offer-yes" onClick={turnOn}>{t('gpuOffer.yes')}</button>
            </div>
          )}
        </div>
      )}
    </Leaving>
  );
}
