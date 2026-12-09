import './style.css';
import './studio/studio.css';
import './reels/reels.css';
import './reels/thumb.css';
import './reels/v2.css';
import './cloud/cloud.css';
import { boot } from './app.js';
import { cloudGate } from './cloud/gate.js';

// online mode asks who is signed in first; locally (Vite + worker on this PC) the app starts as before
async function start() {
  await cloudGate();
  boot();
  if ('serviceWorker' in navigator && window.BX_CLOUD) navigator.serviceWorker.register('/sw.js').catch(() => {});
}
if (document.readyState === 'loading') window.addEventListener('DOMContentLoaded', start);
else start();
