import React from 'react';
import ReactDOM from 'react-dom/client';
import './i18n'; // i18n init must run before any component imports a translation
import App from './App';
import ErrorBoundary from './components/ErrorBoundary';
import createLogger from './core/logger.js';
import { initGlobalErrorHandler } from './core/global-error-handler.js';
import './styles/index.css';
import { THEMES } from './config/constants.js';

const logger = createLogger('Main');

initGlobalErrorHandler();

if (process.env.NODE_ENV === 'development') {
  if (window.__REACT_DEVTOOLS_GLOBAL_HOOK__) {
    window.__REACT_DEVTOOLS_GLOBAL_HOOK__.onCommitFiberRoot = () => {};
  }

  // Surface long-running tasks (>200ms) to find render jank
  if ('PerformanceObserver' in window) {
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        if (entry.duration > 200) {
          logger.warn('Long Task:', Math.round(entry.duration) + 'ms');
        }
      }
    });

    try {
      observer.observe({ entryTypes: ['longtask'] });
    } catch {
      // longtask not supported on every Electron Chromium version — ignore
    }
  }
}

const checkElectronAPI = () => {
  if (!window.electron) {
    logger.warn('Electron API not available - Running in browser mode');
    return;
  }

  logger.debug('Electron API available');
};

const initTheme = () => {
  // A stray / unknown theme value falls back to light.
  const savedTheme = localStorage.getItem('theme');
  document.documentElement.setAttribute(
    'data-theme',
    Object.values(THEMES).includes(savedTheme) ? savedTheme : THEMES.LIGHT
  );
};

const initApp = () => {
  checkElectronAPI();
  initTheme();

  const container = document.getElementById('root');

  if (!container) {
    logger.error('Root element not found!');
    document.body.innerHTML = '<div style="color: red; padding: 20px;">Error: Root element not found!</div>';
    return;
  }

  const root = ReactDOM.createRoot(container);

  root.render(
    <React.StrictMode>
      <ErrorBoundary>
        <App />
      </ErrorBoundary>
    </React.StrictMode>
  );

  logger.success('T-Translate started');
};

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initApp);
} else {
  initApp();
}

if (import.meta.hot) {
  import.meta.hot.accept('./App', () => {
    logger.debug('Hot reload triggered');
  });
}
