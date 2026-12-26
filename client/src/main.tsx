import './styles/icons.css'
import { treaty } from '@elysiajs/eden'
import i18n from "i18next"
import React from 'react'
import {captureReportVerification} from './features/life/report-verification'
import ReactDOM from 'react-dom/client'
import { Helmet } from 'react-helmet'
import zh from '../public/locales/zh/translation.json'
import { initReactI18next } from "react-i18next"
import Modal from 'react-modal'
import type { App as Server } from 'shjdshy-server/src/server'
import App from './App'
import './index.css'
import './styles/blog.css'
import './styles/theme.css'
import './styles/responsive.css'
import './styles/appearance.css'
import './styles/stellar.css'
import { siteName } from './utils/constants'
import { listenSystemMode } from './utils/darkModeUtils'
export const endpoint = process.env.API_URL || 'http://localhost:3001'
export const oauth_url = process.env.API_URL + '/user/github'
export const client = treaty<Server>(endpoint)
captureReportVerification()
window.addEventListener('hashchange',captureReportVerification)
listenSystemMode()
i18n
  .use(initReactI18next) // passes i18n down to react-i18next
  .init({
    resources: { zh: { translation: zh } },
    lng: 'zh',
    fallbackLng: 'zh',
    interpolation: {
      escapeValue: false // react already safes from xss => https://www.i18next.com/translation-function/interpolation#unescape
    }
  });
ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <Helmet>
      <title>{siteName}</title>
    </Helmet>
    <App />
  </React.StrictMode>
)
Modal.setAppElement('#root');
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js', {updateViaCache:'none'}).catch(() => undefined));
}
