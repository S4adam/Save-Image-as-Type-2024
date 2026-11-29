/**
 * @file prefs.js
 * @description Single source of truth for various configuration values.
 */

export const PATHS = {
    OFFSCREEN_HTML: 'src/offscreen/offscreen.html',
    GIF_WORKER: 'vendor/gif.worker.js',
};

// System-level (not user-configurable)
export const CONSTANTS = {
    TIMEOUT: {
        // Until the server starts answering.
        FETCH_MS: 15_000,
        // A save with no progress for this long is stopped.
        STALL_MS: 120_000,
        OFFSCREEN_MS: 5000,
    },
    BADGE: {
        DURATION_MS: 3000,
        COLOR_ERROR: '#F44336',
        COLOR_PROGRESS: '#4CAF50',
        COLOR_PENDING: '#FFC107',
    },
    FILE: {
        // Bigger files can only be saved in their original format.
        MAX_CONVERT_MB: 50,
        // Chrome's canvas limit.
        MAX_CANVAS_PIXELS: 16384 * 16384,
        DEFAULT_MAX_LENGTH: 255,
        MIN_LENGTH: 10,
        // Most systems allow 255 bytes per name; leave room for " (1)".
        MAX_NAME_BYTES: 240,
        MAX_SUBFOLDER_SEGMENT: 100,
        // Sub-folder + filename, to stay under the 260 character path limit on Windows.
        MAX_RELATIVE_PATH: 200,
        DEFAULT_NAME: 'image',
        DEFAULT_BACKGROUND: '#FFFFFF',
    },
    GIF: {
        WORKERS: 2,
        QUALITY: 10,
        FALLBACK_DELAY_MS: 100,
        // Colour used for transparent pixels.
        TRANSPARENT_COLOR: 0xFF00FF,
    },
};

/**
 * The canonical list of supported output formats.
 *
 * @property {string}  value                  - Internal identifier. Used as the context-menu
 *                                              id suffix and the output file extension.
 * @property {string}  label                  - Human-readable name, shown as the chip tooltip.
 * @property {string}  mimeType               - MIME type produced when encoding to this format.
 * @property {'canvas'|'gif'|'bmp'} encoder   - Which encoder in image.js writes this format.
 * @property {boolean} [needsWhiteBackground] - Pre-fill the canvas white before drawing.
 *                                              Required for formats without alpha (JPEG).
 */
export const SUPPORTED_FORMATS = [
    { value: 'JPG', label: 'JPEG', mimeType: 'image/jpeg', encoder: 'canvas', needsWhiteBackground: true },
    { value: 'PNG', label: 'PNG', mimeType: 'image/png', encoder: 'canvas' },
    { value: 'WebP', label: 'WebP', mimeType: 'image/webp', encoder: 'canvas' },
    { value: 'GIF', label: 'GIF', mimeType: 'image/gif', encoder: 'gif' },
    { value: 'BMP', label: 'BMP', mimeType: 'image/bmp', encoder: 'bmp' },
];

/**
 * Finds a format by its value, in any case.
 * @param {string} type - e.g. 'png'.
 * @returns {object|undefined} Entry from SUPPORTED_FORMATS.
 */
export function findFormat(type) {
    return SUPPORTED_FORMATS.find(f => f.value.toLowerCase() === type.toLowerCase());
}

export const DEFAULT_PREFS = {
    downloadInstantly: false,
    menuEverywhere: true,
    contextMenuLabels: SUPPORTED_FORMATS.map(f => f.value),
    defaultFilename: '',
    enableMaxLength: false,
    maxLength: CONSTANTS.FILE.DEFAULT_MAX_LENGTH,
    maxAnimationSizeMb: 512,
    quality: 92,
    bmpTransparency: false,
    subfolder: '',
};

/**
 * Returns user preferences merged with defaults from chrome.storage.sync.
 * @returns {Promise<typeof DEFAULT_PREFS>}
 */
export async function getPrefs() {
    return chrome.storage.sync.get(DEFAULT_PREFS);
}
