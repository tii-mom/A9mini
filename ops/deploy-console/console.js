import { setupRoundPanel } from '/round-ui.js';
import { parseTonAddress } from '/vendor/v15-tx.js';

function canonKey(address) {
  try {
    const { workchain, hash } = parseTonAddress(String(address || '').trim());
    return `${workchain}:${Array.from(hash, (byte) => byte.toString(16).padStart(2, '0')).join('')}`;
  } catch {
    return '';
  }
}

window.addEventListener('DOMContentLoaded', () => {
  const TonConnectUI = window.TON_CONNECT_UI?.TonConnectUI;
  const wallet = TonConnectUI ? new TonConnectUI({
    manifestUrl: 'https://app.a9.lat/tonconnect-manifest.json',
  }) : null;
  setupRoundPanel(() => wallet, canonKey);
});
