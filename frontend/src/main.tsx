import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/golos-text/index.css';
import './styles/tokens.css';
import './styles/global.css';
import { App } from './App';
import { I18nProvider } from './i18n/i18n';
import { ToastProvider } from './components/Toasts';

const root = document.getElementById('root');
if (!root) throw new Error('#root is missing in index.html');

createRoot(root).render(
  <StrictMode>
    <I18nProvider>
      <ToastProvider>
        <App />
      </ToastProvider>
    </I18nProvider>
  </StrictMode>,
);
