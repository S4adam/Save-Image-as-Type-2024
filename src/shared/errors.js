/**
 * @file errors.js
 * @description Errors shown to the user. They hold a _locales message key and are
 * translated in the background script, because the offscreen document has no chrome.i18n.
 */

export class UserError extends Error {
    /**
     * @param {string} key    - Message name in _locales/<lang>/messages.json.
     * @param {...*}   params - Values for the message's placeholders.
     */
    constructor(key, ...params) {
        super(key);
        this.key = key;
        this.params = params.map(String);
    }
}

/**
 * Turns an error into a plain object, so it can be sent as a message.
 * @param {Error} err
 * @returns {{ key?: string, params?: string[], message: string }}
 */
export function serializeError(err) {
    return err instanceof UserError
        ? { key: err.key, params: err.params, message: err.message }
        : { message: err?.message || String(err) };
}

/**
 * Turns a plain object from serializeError() back into an error.
 * @param {{ key?: string, params?: string[], message: string }} data
 * @returns {Error}
 */
export function deserializeError(data) {
    return data?.key ? new UserError(data.key, ...data.params) : new Error(data?.message || 'Unknown error');
}

/**
 * Returns the text to show the user: translated for a UserError, as is otherwise.
 * @param {Error} err
 * @returns {string}
 */
export function errorText(err) {
    if (err instanceof UserError) return chrome.i18n.getMessage(err.key, err.params) || err.key;
    return err?.message || String(err);
}
