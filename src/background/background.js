/**
 * @file background.js
 * @description Background script (service worker on Chrome, event page on Firefox).
 * Handles the context menu, the save queue and downloads. Images are converted
 * in the offscreen document on Chrome and right here on Firefox.
 */

import { getPrefs, PATHS, CONSTANTS } from '../shared/prefs.js';
import { buildFilename, isImageUrl } from '../shared/filename.js';
import { processImage } from '../shared/image.js';
import { UserError, deserializeError, errorText } from '../shared/errors.js';

const { TIMEOUT, BADGE } = CONSTANTS;

const USE_OFFSCREEN = 'offscreen' in chrome;

// The extra contexts are for images the browser doesn't see as images
// (under overlays, inline SVG, canvas, video, CSS backgrounds).
const MENU_CONTEXTS_EVERYWHERE = ['image', 'page', 'link', 'frame', 'video'];
const MENU_CONTEXTS_IMAGES = ['image'];

// The options page opens after install, and after updating from a version older
// than this. Bump it when a release adds options people should see.
const SHOW_OPTIONS_AFTER_UPDATE_FROM = '2.3.0';

const LOG_PREFIX = '[Save Image Extension]';

const STATE = {
    badgeTimeoutId: null,
    creatingOffscreen: null,
    menuBuildPromise: Promise.resolve(),
    lastActivity: 0,
};

/**
 * Images are saved one at a time.
 */
const QUEUE = {
    jobs: [],
    running: false,
};

/**
 * Rejects with `error` if the promise doesn't settle within `ms`.
 */
function withTimeout(promise, ms, error) {
    let timeoutId;
    const timeout = new Promise((_, reject) => {
        timeoutId = setTimeout(() => reject(error), ms);
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timeoutId));
}

// ─── Downloads ────────────────────────────────────────────────────────────────

/**
 * Starts the download.
 * @param {string}  url
 * @param {string}  filename - May include a relative sub-path.
 * @param {boolean} saveAs   - Whether to show the Save As dialog.
 * @returns {Promise<number|null>} Download id, or null if cancelled.
 */
async function startDownload(url, filename, saveAs) {
    try {
        return await chrome.downloads.download({ url, filename, saveAs });
    } catch (err) {
        if (/cancel/i.test(err.message)) return null;
        throw new UserError('errorOnSaving', err.message);
    }
}

/**
 * Waits until the download is done with its URL, so the blob can be revoked.
 * @param {number} id
 * @returns {Promise<string>} Error code if the download failed, otherwise ''.
 */
function waitForDownload(id) {
    return new Promise((resolve) => {
        const finish = (item = { state: 'complete' }) => {
            if (item.state === 'in_progress') return;
            chrome.downloads.onChanged.removeListener(listener);
            resolve(item.state === 'interrupted' ? item.error ?? 'UNKNOWN' : '');
        };
        const listener = (delta) => {
            if (delta.id === id && delta.state) {
                chrome.downloads.search({ id }).then(([item]) => finish(item));
            }
        };
        chrome.downloads.onChanged.addListener(listener);

        // In case it already finished.
        chrome.downloads.search({ id }).then(([item]) => finish(item));
    });
}

/**
 * Frees a Blob URL made by image.js, wherever it was made.
 * @param {string} url
 */
function revokeBlob(url) {
    if (USE_OFFSCREEN) {
        chrome.runtime.sendMessage({ op: 'revokeBlob', target: 'offscreen', url }).catch(() => { });
    } else {
        URL.revokeObjectURL(url);
    }
}

// ─── Notification / Badge ─────────────────────────────────────────────────────

function setBadge(text, color) {
    if (color) chrome.action.setBadgeBackgroundColor({ color }).catch(() => { });
    chrome.action.setBadgeText({ text }).catch(() => { });
}

/**
 * Shortens data: URLs (inline SVG, canvas) to their type, for display.
 * @param {string} url
 * @returns {string}
 */
function describeSource(url = '') {
    return url.startsWith('data:') ? url.slice(0, url.search(/[;,]/)) : url;
}

/**
 * Shows an error badge and stores the message for the options page.
 * @param {Error}  err
 * @param {string} [srcUrl]
 */
function notify(err, srcUrl) {
    const message = errorText(err);
    console.error(LOG_PREFIX, message);
    chrome.storage.session.set({
        lastError: { message, srcUrl: describeSource(srcUrl), time: Date.now() },
    }).catch(() => { });

    clearTimeout(STATE.badgeTimeoutId);
    setBadge('!', BADGE.COLOR_ERROR);

    STATE.badgeTimeoutId = setTimeout(() => {
        STATE.badgeTimeoutId = null;
        updatePendingBadge();
    }, BADGE.DURATION_MS);
}

/**
 * Shows how many images are waiting. An error badge stays until its own timeout.
 */
function updatePendingBadge() {
    if (STATE.badgeTimeoutId) return;

    const pending = QUEUE.jobs.length + (QUEUE.running ? 1 : 0);
    setBadge(pending > 0 ? String(pending) : '', BADGE.COLOR_PENDING);
}

/**
 * Shows GIF conversion progress on the badge, and keeps the stall timeout from firing.
 * @param {number} percent - 0-100
 */
function onJobProgress(percent) {
    STATE.lastActivity = Date.now();

    if (percent >= 100) updatePendingBadge();
    else if (percent > 0) setBadge(`${percent}%`, BADGE.COLOR_PROGRESS);
}

// ─── Conversion ───────────────────────────────────────────────────────────────

/**
 * Creates the offscreen document if it doesn't exist yet.
 * @param {string} path - Extension-relative path to the offscreen HTML.
 */
async function setupOffscreenDocument(path) {
    const offscreenUrl = chrome.runtime.getURL(path);

    if ('getContexts' in chrome.runtime) {
        const contexts = await chrome.runtime.getContexts({
            contextTypes: ['OFFSCREEN_DOCUMENT'],
            documentUrls: [offscreenUrl],
        });
        if (contexts.length > 0) return;
    } else {
        // Fallback for Chrome 109-115.
        const matchedClients = await clients.matchAll({ includeUncontrolled: true });
        if (matchedClients.some(client => client.url === offscreenUrl)) return;
    }

    if (STATE.creatingOffscreen) {
        await withTimeout(STATE.creatingOffscreen, TIMEOUT.OFFSCREEN_MS, new UserError('errorConverterCrashed'));
        return;
    }

    try {
        STATE.creatingOffscreen = chrome.offscreen.createDocument({
            url: offscreenUrl,
            reasons: ['BLOBS'],
            justification: 'Encode image to target format using Canvas API and Web Workers',
        });
        await STATE.creatingOffscreen;
    } catch (err) {
        if (!err.message.includes('Only a single offscreen document may be created')) {
            throw err;
        }
    } finally {
        STATE.creatingOffscreen = null;
    }
}

/**
 * Converts in the offscreen document on Chrome, or right here on Firefox.
 * @param {object} job - See processImage() in image.js.
 * @returns {Promise<{ url: string, contentDisposition: string, finalUrl: string }>}
 */
async function convert(job) {
    if (!USE_OFFSCREEN) return processImage(job, onJobProgress);

    await setupOffscreenDocument(PATHS.OFFSCREEN_HTML);

    let response;
    try {
        response = await chrome.runtime.sendMessage({ op: 'convert', target: 'offscreen', job });
    } catch {
        // The offscreen document closed or crashed, usually from running out of memory.
        throw new UserError('errorConverterCrashed');
    }
    if (!response?.ok) throw deserializeError(response?.error);
    return response.result;
}

/**
 * Closes the offscreen document, which also stops anything still running in it.
 */
function closeConverter() {
    if (USE_OFFSCREEN) chrome.offscreen.closeDocument().catch(() => { });
}

/**
 * Gives up when there is no progress for TIMEOUT.STALL_MS, so long GIF
 * conversions aren't cut off while they're still going.
 * @param {object} job
 * @returns {Promise<{ url: string, contentDisposition: string, finalUrl: string }>}
 */
async function convertUntilStalled(job) {
    STATE.lastActivity = Date.now();

    let intervalId;
    const stalled = new Promise((_, reject) => {
        intervalId = setInterval(() => {
            if (Date.now() - STATE.lastActivity > TIMEOUT.STALL_MS) reject(new UserError('errorTimedOut'));
        }, 1000);
    });

    const conversion = convert(job);
    try {
        return await Promise.race([conversion, stalled]);
    } catch (err) {
        if (err.key === 'errorTimedOut') {
            conversion.then(late => revokeBlob(late.url), () => { });
            closeConverter();
        }
        throw err;
    } finally {
        clearInterval(intervalId);
    }
}

// ─── Save Queue ───────────────────────────────────────────────────────────────

/**
 * @typedef {object} SaveItem
 * @property {string} srcUrl - Image URL, or a data: URL from the page.
 * @property {string} label  - Alt text or title, for the filename.
 * @property {string} type   - Target format, e.g. 'png'.
 * @property {object} prefs
 */

/**
 * Adds an image to the queue and starts saving if nothing is running yet.
 * @param {SaveItem} item
 */
function enqueue(item) {
    QUEUE.jobs.push(item);
    updatePendingBadge();
    drainQueue();
}

/**
 * Saves the queued images one by one. Calling it while it runs does nothing.
 */
async function drainQueue() {
    if (QUEUE.running) return;
    QUEUE.running = true;

    // Chrome kills an idle service worker after 30s, even during a slow download
    // or an open Save As dialog. Any extension API call resets the timer.
    const keepAlive = setInterval(() => chrome.runtime.getPlatformInfo(), 20_000);

    while (QUEUE.jobs.length > 0) {
        const item = QUEUE.jobs.shift();
        updatePendingBadge();

        try {
            await saveImage(item);
        } catch (err) {
            notify(err, item.srcUrl);
        }
    }

    clearInterval(keepAlive);
    QUEUE.running = false;
    updatePendingBadge();
    closeConverter();
}

/**
 * Converts one image and downloads it.
 * @param {SaveItem} item
 */
async function saveImage({ srcUrl, label, type, prefs }) {
    const result = await convertUntilStalled({
        src: srcUrl,
        type,
        quality: prefs.quality,
        bmpTransparency: prefs.bmpTransparency,
        maxAnimationSizeMb: prefs.maxAnimationSizeMb,
    });

    try {
        const filename = buildFilename({ srcUrl, label, ...result }, type, prefs);
        const downloadId = await startDownload(result.url, filename, !prefs.downloadInstantly);
        const error = downloadId ? await waitForDownload(downloadId) : '';
        if (error && error !== 'USER_CANCELED') throw new UserError('errorOnSaving', error);
    } finally {
        revokeBlob(result.url);
    }
}

// ─── Context Menu ─────────────────────────────────────────────────────────────

/**
 * Rebuilds the right-click context menu from current preferences.
 */
function buildContextMenu() {
    STATE.menuBuildPromise = STATE.menuBuildPromise
        .then(async () => {
            await chrome.contextMenus.removeAll();
            const prefs = await getPrefs();
            const contexts = prefs.menuEverywhere ? MENU_CONTEXTS_EVERYWHERE : MENU_CONTEXTS_IMAGES;

            for (const type of prefs.contextMenuLabels) {
                chrome.contextMenus.create({
                    id: 'save_as_' + type.toLowerCase(),
                    title: chrome.i18n.getMessage('saveAs', [type]) || `Save as ${type}`,
                    contexts,
                });
            }

            if (prefs.contextMenuLabels.length > 0) {
                chrome.contextMenus.create({ id: 'sep_1', type: 'separator', contexts });
            }

            chrome.contextMenus.create({
                id: 'options',
                title: chrome.i18n.getMessage('openOpt') || 'Options',
                contexts,
            });
        })
        .catch(err => {
            console.error(LOG_PREFIX, 'Failed to build context menu:', err);
        });
}

/**
 * Asks the content script what was under the right-click.
 * @param {chrome.tabs.Tab} [tab]
 * @param {number}          frameId
 * @returns {Promise<{ url: string, label: string, kind: 'media'|'background' }|null>}
 */
async function findImageInPage(tab, frameId) {
    if (!(tab?.id >= 0)) return null;

    let found;
    try {
        found = await chrome.tabs.sendMessage(tab.id, { target: 'content', op: 'findImage' }, { frameId });
    } catch {
        // No content script in this tab, e.g. a page where extensions are blocked.
        return null;
    }
    if (found?.error) throw new UserError(found.error);
    return found ?? null;
}

/**
 * Finds the image for the clicked menu item and queues it.
 * @param {chrome.contextMenus.OnClickData} info
 * @param {chrome.tabs.Tab}                 [tab]
 */
async function handleMenuClick(info, tab) {
    const { menuItemId } = info;

    if (menuItemId === 'options') {
        chrome.runtime.openOptionsPage();
        return;
    }
    if (!String(menuItemId).startsWith('save_as_')) return;

    try {
        const found = await findImageInPage(tab, info.frameId);
        // For a video, srcUrl is the video itself, not an image.
        const browserImage = info.mediaType === 'image' ? info.srcUrl : null;
        const linkedImage = info.linkUrl && isImageUrl(info.linkUrl) ? info.linkUrl : null;
        // A CSS background is only a guess, the browser's own image wins.
        const useFound = found && !(found.kind === 'background' && (browserImage || linkedImage));
        const srcUrl = useFound ? found.url : browserImage ?? linkedImage;
        if (!srcUrl) throw new UserError('errorNoImageFound');

        enqueue({
            srcUrl,
            label: useFound ? found.label : '',
            type: String(menuItemId).replace('save_as_', ''),
            prefs: await getPrefs(),
        });
    } catch (err) {
        notify(err, info.mediaType === 'image' ? info.srcUrl : info.pageUrl);
    }
}

/**
 * Chrome doesn't add content scripts to tabs that were open before an install or
 * update, so add it to them. Firefox does it by itself and has no "scripting" permission.
 */
async function injectIntoOpenTabs() {
    const files = chrome.runtime.getManifest().content_scripts[0].js;
    for (const tab of await chrome.tabs.query({})) {
        chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, files }).catch(() => { });
    }
}

// ─── Lifecycle ────────────────────────────────────────────────────────────────

/**
 * Compares versions like "2.2.0" and "2.3.0" number by number.
 */
function isOlderVersion(version, than) {
    const a = version.split('.').map(Number);
    const b = than.split('.').map(Number);
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
        if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) < (b[i] || 0);
    }
    return false;
}

chrome.runtime.onInstalled.addListener(({ reason, previousVersion }) => {
    buildContextMenu();
    // Browser updates fire onInstalled too, with a different reason.
    if (reason !== 'install' && reason !== 'update') return;

    chrome.storage.local.set({ updatedAt: Date.now() });
    if ('scripting' in chrome) injectIntoOpenTabs();
    if (reason === 'install' || isOlderVersion(previousVersion, SHOW_OPTIONS_AFTER_UPDATE_FROM)) {
        chrome.runtime.openOptionsPage().catch(() => { });
    }
});

chrome.runtime.onStartup.addListener(buildContextMenu);

let menuDebounce = null;
chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'sync' && (changes.contextMenuLabels || changes.menuEverywhere)) {
        // Wait before rebuilding
        clearTimeout(menuDebounce);
        menuDebounce = setTimeout(buildContextMenu, 300);
    }
});

chrome.runtime.onMessage.addListener((message) => {
    if (message?.target === 'background' && message.op === 'progress') {
        onJobProgress(message.percent ?? 0);
    }
});

chrome.contextMenus.onClicked.addListener(handleMenuClick);
