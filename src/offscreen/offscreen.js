/**
 * @file offscreen.js
 * @description Offscreen document, Chrome only. Manifest V3 service workers have no
 * DOM or Canvas API, so image.js runs here. Firefox runs it in the background page.
 */

import { processImage } from '../shared/image.js';
import { serializeError } from '../shared/errors.js';

// ─── Messaging ────────────────────────────────────────────────────────────────

/**
 * Sends a progress update to background.js, to update the action badge.
 * @param {number} percent - 0-100
 */
function reportProgress(percent) {
    chrome.runtime.sendMessage({ op: 'progress', target: 'background', percent }).catch(() => { });
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    const { op, target } = message ?? {};
    if (target !== 'offscreen') return false;

    if (op === 'convert') {
        processImage(message.job, reportProgress)
            .then(result => sendResponse({ ok: true, result }))
            .catch(err => sendResponse({ ok: false, error: serializeError(err) }));
        return true;
    }

    if (op === 'revokeBlob' && message.url?.startsWith('blob:')) {
        URL.revokeObjectURL(message.url);
    }
    return false;
});
