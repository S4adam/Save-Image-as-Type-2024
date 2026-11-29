/**
 * @file filename.js
 * @description Builds the download path. Takes the original filename like the
 * browser's own "Save image as", then applies the naming options.
 */

import { CONSTANTS } from './prefs.js';

const { FILE } = CONSTANTS;

// Keep in sync with IMAGE_FILE in target.js.
const IMAGE_TYPES = 'jpe?g|jfif|png|apng|gif|webp|avif|bmp|svg|ico|tiff?';

const IMAGE_EXT = new RegExp(`\\.(${IMAGE_TYPES})$`, 'i');

// Removed from the name, the target format adds its own.
const STRIP_EXT = new RegExp(`(\\.(${IMAGE_TYPES}|php|aspx?|ashx|jsp|cgi))+$`, 'i');

// Reserved on Windows, with or without an extension.
const RESERVED_NAME = /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i;

// ─── Sanitizing ───────────────────────────────────────────────────────────────

/**
 * Makes a file or folder name safe on all systems. Keeps letters and digits of
 * any language and a few symbols, and trims dots and spaces at the ends.
 * @param {string} raw
 * @returns {string}
 */
function sanitizeName(raw) {
    const name = raw
        .replace(/[^\p{L}\p{M}\p{N} _\-.,@()[\]'!&+=]+/gu, ' ')
        .replace(/\s+/g, ' ')
        .replace(/^[\s.]+|[\s.]+$/g, '');
    return RESERVED_NAME.test(name) ? '_' + name : name;
}

/**
 * Sanitizes the sub-folder setting. chrome.downloads only accepts paths
 * relative to the Downloads folder.
 * @param  {string} raw - The raw value from the text input.
 * @returns {string}     Relative path ("my-photos/2024") or "".
 */
export function sanitizeSubfolder(raw) {
    return (raw ?? '')
        .split(/[/\\]/)
        .map(segment => sanitizeName(segment.slice(0, FILE.MAX_SUBFOLDER_SEGMENT)))
        .filter(Boolean)
        .join('/');
}

/**
 * Cuts a name to maxChars characters and maxBytes UTF-8 bytes, whichever comes first.
 * @param {string} name
 * @param {number} maxChars
 * @param {number} maxBytes
 * @returns {string}
 */
function fitLength(name, maxChars, maxBytes) {
    const encoder = new TextEncoder();
    const chars = Array.from(name).slice(0, maxChars);
    while (encoder.encode(chars.join('')).length > maxBytes) chars.pop();
    return chars.join('');
}

// ─── Reading Names ────────────────────────────────────────────────────────────

/**
 * Decodes %XX escapes as bytes in the given charset.
 * @param {string} value
 * @param {string} charset - e.g. 'utf-8' or 'iso-8859-1'.
 * @returns {string}
 */
function percentDecode(value, charset) {
    const bytes = [];
    for (let i = 0; i < value.length; i++) {
        const hex = value.slice(i + 1, i + 3);
        if (value[i] === '%' && /^[0-9a-f]{2}$/i.test(hex)) {
            bytes.push(parseInt(hex, 16));
            i += 2;
        } else {
            bytes.push(value.charCodeAt(i));
        }
    }
    return new TextDecoder(charset).decode(new Uint8Array(bytes));
}

/**
 * Headers are read as one character per byte, but servers often send raw UTF-8
 * in filename="...". Reads such text again as UTF-8.
 * @param {string} text
 * @returns {string}
 */
function fixUtf8(text) {
    if (!/^[\x00-\xff]*$/.test(text)) return text;
    try {
        return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(text, c => c.charCodeAt(0)));
    } catch {
        return text;
    }
}

/**
 * Gets the filename from a Content-Disposition header. filename*= wins over filename=.
 * @param {string} header
 * @returns {string}
 */
export function parseContentDisposition(header) {
    const extended = header.match(/filename\*\s*=\s*([\w-]+)'[^']*'([^;]+)/i);
    if (extended) {
        try { return percentDecode(extended[2].trim(), extended[1]); } catch { /* Try filename= */ }
    }
    const plain = header.match(/filename\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^;]+))/i);
    if (!plain) return '';
    return fixUtf8((plain[1]?.replace(/\\(.)/g, '$1') ?? plain[2]).trim());
}

function lastPathSegment(path) {
    const segment = path.split('/').filter(Boolean).pop() ?? '';
    try { return decodeURIComponent(segment); } catch { return segment; }
}

/**
 * @param {string} url
 * @returns {boolean} Whether the path ends in an image extension.
 */
export function isImageUrl(url) {
    try {
        return IMAGE_EXT.test(new URL(url).pathname);
    } catch {
        return false;
    }
}

/**
 * Gets a name from a URL: the last path segment, or an image name from the
 * query string if the path has none.
 * @param {string} url
 * @returns {string}
 */
function nameFromUrl(url) {
    if (!url || url.startsWith('data:') || url.startsWith('blob:')) return '';

    let parsed;
    try { parsed = new URL(url); } catch { return ''; }

    const segment = lastPathSegment(parsed.pathname);
    if (IMAGE_EXT.test(segment)) return segment;

    // e.g. /_next/image?url=%2Fphotos%2Fcat.png&w=640 or /view.php?file=cat.jpg
    for (const value of parsed.searchParams.values()) {
        const name = lastPathSegment(value.replace(/[?#].*/, ''));
        if (IMAGE_EXT.test(name)) return name;
    }
    return segment;
}

// ─── Filename ─────────────────────────────────────────────────────────────────

/**
 * Builds the download path. The name is picked in this order:
 * Content-Disposition, the URL, then the label from the page.
 *
 * @param {object} source
 * @param {string} source.srcUrl             - Original image URL.
 * @param {string} source.finalUrl           - URL after redirects.
 * @param {string} source.contentDisposition - Response header, or ''.
 * @param {string} [source.label]            - Alt text or title from the page.
 * @param {string} type                      - Target file extension.
 * @param {object} prefs
 * @returns {string}
 */
export function buildFilename(source, type, prefs) {
    // Names with an image extension first, e.g. after a redirect.
    const urlNames = [nameFromUrl(source.srcUrl), nameFromUrl(source.finalUrl)];
    const candidates = [
        parseContentDisposition(source.contentDisposition ?? ''),
        ...urlNames.filter(name => IMAGE_EXT.test(name)),
        ...urlNames,
        source.label ?? '',
    ];
    const base = candidates
        .map(name => sanitizeName(name.replace(STRIP_EXT, '')))
        .find(Boolean) || FILE.DEFAULT_NAME;

    const prefix = sanitizeName(prefs.defaultFilename ?? '');
    const ext = '.' + type.toLowerCase();
    const subfolder = sanitizeSubfolder(prefs.subfolder);

    let maxLength = FILE.MAX_RELATIVE_PATH - (subfolder ? subfolder.length + 1 : 0);
    if (prefs.enableMaxLength) {
        const limit = parseInt(prefs.maxLength, 10) || FILE.DEFAULT_MAX_LENGTH;
        maxLength = Math.min(maxLength, Math.max(limit, FILE.MIN_LENGTH));
    }

    let name = prefix ? `${prefix}_${base}` : base;
    name = fitLength(name, maxLength - ext.length, FILE.MAX_NAME_BYTES - ext.length);
    name = sanitizeName(name) || FILE.DEFAULT_NAME;

    return subfolder ? `${subfolder}/${name}${ext}` : name + ext;
}
