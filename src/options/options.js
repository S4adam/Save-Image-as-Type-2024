/**
 * @file options.js
 * @description Logic handler for the Options UI.
 * Manages settings persistence and dirty-state tracking.
 */

import { getPrefs, DEFAULT_PREFS, SUPPORTED_FORMATS } from '../shared/prefs.js';
import { sanitizeSubfolder } from '../shared/filename.js';

const STATUS_DURATION_MS = 3000;

const REMOVAL_ARTICLE_URL = 'https://www.xda-developers.com/google-featuring-chrome-extension-months-malicious/';

// ─── DOM References ───────────────────────────────────────────────────────────

const UI = Object.freeze({
    form: document.getElementById('options-form'),
    headerVersion: document.getElementById('header-version'),
    errorBanner: document.getElementById('error-banner'),
    errorTime: document.getElementById('error-time'),
    errorMessage: document.getElementById('error-message'),
    errorSource: document.getElementById('error-source'),
    btnDismissError: document.getElementById('btn-dismiss-error'),
    introBox: document.getElementById('intro-box'),
    introDesc: document.getElementById('intro-desc'),
    btnCollapse: document.getElementById('btn-collapse'),
    btnRevert: document.getElementById('btn-revert'),
    btnSave: document.getElementById('btn-save'),
    btnReset: document.getElementById('btn-reset'),
    status: document.getElementById('status'),
    formatGrid: document.getElementById('format-grid'),

    downloadInstantly: document.getElementById('download-instantly'),
    menuEverywhere: document.getElementById('menu-everywhere'),
    bmpTransparency: document.getElementById('bmp-transparency'),
    maxAnimationSize: document.getElementById('max-animation-size'),
    maxAnimationSizeDisplay: document.getElementById('max-animation-size-display'),
    quality: document.getElementById('quality'),
    qualityDisplay: document.getElementById('quality-display'),

    defaultFilename: document.getElementById('default-filename'),
    subfolder: document.getElementById('subfolder'),
    subfolderHint: document.getElementById('subfolder-hint'),
    enableMaxLength: document.getElementById('enable-max-length'),
    maxLengthContainer: document.getElementById('max-length-container'),
    maxLength: document.getElementById('max-length'),
    maxLengthDisplay: document.getElementById('max-length-display'),
    lengthWarning: document.getElementById('length-warning'),

    /** @returns {NodeListOf<HTMLInputElement>} */
    get contextMenuLabels() {
        return document.querySelectorAll('input[name="context-menu-labels"]');
    },
});

// ─── Form State ───────────────────────────────────────────────────────────────

/**
 * The settings as they were after loading or saving, to spot unsaved changes.
 */
let savedPrefs = null;

/**
 * Reads every setting from the form, in the same shape as DEFAULT_PREFS.
 * @returns {typeof DEFAULT_PREFS}
 */
function readForm() {
    return {
        downloadInstantly: UI.downloadInstantly.checked,
        menuEverywhere: UI.menuEverywhere.checked,
        contextMenuLabels: Array.from(UI.contextMenuLabels).filter(cb => cb.checked).map(cb => cb.value),
        defaultFilename: UI.defaultFilename.value.trim(),
        enableMaxLength: UI.enableMaxLength.checked,
        maxLength: parseInt(UI.maxLength.value, 10),
        maxAnimationSizeMb: parseInt(UI.maxAnimationSize.value, 10),
        quality: parseInt(UI.quality.value, 10),
        bmpTransparency: UI.bmpTransparency.checked,
        subfolder: UI.subfolder.value.trim(),
    };
}

/**
 * Fills the form from a prefs object.
 * @param {typeof DEFAULT_PREFS} prefs
 */
function hydrateUI(prefs) {
    renderFormatChips(prefs.contextMenuLabels);
    UI.downloadInstantly.checked = prefs.downloadInstantly;
    UI.menuEverywhere.checked = prefs.menuEverywhere;
    UI.bmpTransparency.checked = prefs.bmpTransparency;
    UI.defaultFilename.value = prefs.defaultFilename;
    UI.subfolder.value = prefs.subfolder;
    UI.enableMaxLength.checked = prefs.enableMaxLength;
    UI.maxLength.value = prefs.maxLength;
    UI.maxAnimationSize.value = prefs.maxAnimationSizeMb;
    UI.quality.value = prefs.quality;

    updateDependentUI();
}

/**
 * Updates everything that depends on other controls: slider values, the length
 * limit and its warning, and the sub-folder preview.
 */
function updateDependentUI() {
    UI.maxLengthDisplay.textContent = UI.maxLength.value;
    UI.maxAnimationSizeDisplay.textContent = UI.maxAnimationSize.value;
    UI.qualityDisplay.textContent = UI.quality.value;

    const lengthEnabled = UI.enableMaxLength.checked;
    UI.maxLengthContainer.classList.toggle('disabled', !lengthEnabled);
    UI.maxLengthContainer.setAttribute('aria-hidden', String(!lengthEnabled));

    // The prefix leaves no room for the filename (.webp is the longest extension).
    const prefix = UI.defaultFilename.value.trim();
    const room = parseInt(UI.maxLength.value, 10) - '.webp'.length - (prefix ? prefix.length + 1 : 0);
    UI.lengthWarning.hidden = !(lengthEnabled && room < 1);

    const subfolder = sanitizeSubfolder(UI.subfolder.value);
    const path = subfolder ? `./${subfolder}/<filename>.ext` : './<filename>.ext';
    UI.subfolderHint.textContent = chrome.i18n.getMessage('optSubfolderHint', [path]) || `Result: ${path}`;
}

/**
 * Enables Save and Revert only when there are unsaved changes.
 */
function syncSaveButton() {
    const isDirty = JSON.stringify(readForm()) !== JSON.stringify(savedPrefs);
    UI.btnSave.disabled = !isDirty;
    UI.btnRevert.disabled = !isDirty;
}

/**
 * Renders format chip elements into the grid from SUPPORTED_FORMATS.
 * @param {string[]} checkedFormats
 */
function renderFormatChips(checkedFormats) {
    UI.formatGrid.replaceChildren(...SUPPORTED_FORMATS.map(fmt => {
        const id = `fmt-${fmt.value.toLowerCase()}`;

        const input = document.createElement('input');
        input.type = 'checkbox';
        input.name = 'context-menu-labels';
        input.value = fmt.value;
        input.id = id;
        input.defaultChecked = checkedFormats.includes(fmt.value);

        const label = document.createElement('label');
        label.htmlFor = id;
        label.title = fmt.label;
        label.textContent = fmt.value;

        const chip = document.createElement('div');
        chip.className = 'format-chip';
        chip.append(input, label);
        return chip;
    }));
}

// ─── Localisation ─────────────────────────────────────────────────────────────

/**
 * Replaces [data-i18n] text and [data-i18n-*] attributes with the browser-locale translation.
 */
function localizeHtmlPage() {
    const targets = [
        ['data-i18n', (el, msg) => { el.textContent = msg; }],
        ['data-i18n-aria-label', (el, msg) => el.setAttribute('aria-label', msg)],
        ['data-i18n-placeholder', (el, msg) => el.setAttribute('placeholder', msg)],
        ['data-i18n-title', (el, msg) => el.setAttribute('title', msg)],
    ];
    for (const [attribute, apply] of targets) {
        document.querySelectorAll(`[${attribute}]`).forEach(el => {
            const msg = chrome.i18n.getMessage(el.getAttribute(attribute));
            if (msg) apply(el, msg);
        });
    }
}

// ─── Header, Error Banner & Intro ─────────────────────────────────────────────

/**
 * Shows the version and when this browser installed or updated the extension.
 * @param {number} [updatedAt] - Timestamp saved by background.js on install/update.
 */
function renderVersion(updatedAt) {
    let text = 'v' + chrome.runtime.getManifest().version;

    if (updatedAt) {
        const date = new Date(updatedAt).toLocaleDateString(undefined, {
            year: 'numeric', month: 'short', day: 'numeric',
        });
        text += ' · ' + (chrome.i18n.getMessage('optUpdatedOn', [date]) || `updated ${date}`);
    }
    UI.headerVersion.textContent = text;
}

/**
 * Shows the last failed save, kept by background.js until dismissed.
 * @param {{ message: string, srcUrl: string, time: number }} [lastError]
 */
function renderLastError(lastError) {
    UI.errorBanner.hidden = !lastError;
    if (!lastError) return;

    UI.errorTime.textContent = '· ' + new Date(lastError.time).toLocaleTimeString(undefined, {
        hour: '2-digit', minute: '2-digit',
    });
    UI.errorMessage.textContent = lastError.message;
    UI.errorSource.textContent = lastError.srcUrl;
    UI.errorSource.title = lastError.srcUrl;
}

function setIntroCollapsed(collapsed) {
    UI.introBox.classList.toggle('collapsed', collapsed);
}

/**
 * Fills the intro text, turning its $LINK$ placeholder into a link to the article.
 */
function renderIntro() {
    const token = '{link}';
    const text = chrome.i18n.getMessage('optIntroDesc', [token]);
    if (!text) return;

    const [before, after = ''] = text.split(token);
    const link = document.createElement('a');
    link.href = REMOVAL_ARTICLE_URL;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = chrome.i18n.getMessage('optIntroRemovedLink') || 'removed';

    UI.introDesc.replaceChildren(before, link, after);
}

// ─── Status Message ───────────────────────────────────────────────────────────

let statusTimer = null;

/**
 * Briefly displays a status message in the footer.
 * @param {string}  text
 * @param {'success'|'error'} [type='success']
 */
function showStatus(text, type = 'success') {
    clearTimeout(statusTimer);

    UI.status.textContent = text;
    UI.status.className = `status show${type === 'error' ? ' error' : ''}`;

    statusTimer = setTimeout(() => {
        UI.status.classList.remove('show', 'error');
    }, STATUS_DURATION_MS);
}

// ─── Core Actions ─────────────────────────────────────────────────────────────

/**
 * Loads the settings into the form. savedPrefs is read back from the form,
 * because sliders round old stored values to their steps.
 */
async function restoreOptions() {
    localizeHtmlPage();
    renderIntro();

    try {
        const [prefs, local, session] = await Promise.all([
            getPrefs(),
            chrome.storage.local.get(['introCollapsed', 'updatedAt']),
            chrome.storage.session.get('lastError'),
        ]);
        hydrateUI(prefs);
        renderVersion(local.updatedAt);
        renderLastError(session.lastError);
        setIntroCollapsed(local.introCollapsed === true);

        savedPrefs = readForm();
        syncSaveButton();
    } finally {
        document.body.classList.remove('loading');
    }
}

/**
 * Validates the form and persists it to sync storage.
 * @param {SubmitEvent} e
 */
async function saveOptions(e) {
    e.preventDefault();

    const prefs = readForm();
    if (prefs.contextMenuLabels.length === 0) {
        showStatus(chrome.i18n.getMessage('errorNoFormats') || 'Select at least one format.', 'error');
        return;
    }

    prefs.subfolder = sanitizeSubfolder(prefs.subfolder);
    UI.subfolder.value = prefs.subfolder;

    await chrome.storage.sync.set(prefs);

    savedPrefs = prefs;
    updateDependentUI();
    syncSaveButton();
    showStatus(chrome.i18n.getMessage('optSavedSuccess') || 'Options saved.', 'success');
}

// ─── Event Listeners ──────────────────────────────────────────────────────────

UI.form.addEventListener('input', () => {
    updateDependentUI();
    syncSaveButton();
});

UI.form.addEventListener('submit', saveOptions);

UI.btnReset.addEventListener('click', () => {
    // Not saved until Save is clicked.
    hydrateUI(DEFAULT_PREFS);
    syncSaveButton();
});

UI.btnRevert.addEventListener('click', () => {
    hydrateUI(savedPrefs);
    syncSaveButton();
});

UI.btnDismissError.addEventListener('click', () => {
    chrome.storage.session.remove('lastError');
});

chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'session' && changes.lastError) {
        renderLastError(changes.lastError.newValue);
    }
});

UI.btnCollapse.addEventListener('click', () => {
    const collapsed = !UI.introBox.classList.contains('collapsed');
    setIntroCollapsed(collapsed);
    chrome.storage.local.set({ introCollapsed: collapsed });
});

// ─── Init ─────────────────────────────────────────────────────────────────────

restoreOptions();
