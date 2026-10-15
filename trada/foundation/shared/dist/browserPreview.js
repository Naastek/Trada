import { parseReadOnlyPreviewContext } from './readOnlyPreview.js';
import { TRADA_API_BASE_PATHS } from './runtimeTopology.js';
import { MODULE_KEYS } from './appManifest.js';
let activeContext = null;
export function isReadOnlyPreviewActive() { return activeContext !== null; }
export function previewReadUrl(value) {
    if (!activeContext || typeof location === 'undefined')
        return value;
    const url = new URL(value, location.href);
    if (url.origin !== location.origin)
        return value;
    url.searchParams.set('readonlyPreview', activeContext.id);
    return `${url.pathname}${url.search}${url.hash}`;
}
/** Browser session transport only; app-owned policies decide what data may be shown. */
export function createBrowserPreviewController(options = {}) {
    const endpoint = `${TRADA_API_BASE_PATHS.passauth}/passauth/readonly-preview`;
    const nativeFetch = window.fetch.bind(window);
    const listeners = new Set();
    const requests = new Set();
    let state = { actor: null, pending: true, canStart: false, invalid: false, context: null, accounts: [], modules: [], error: '' };
    let epoch = 0;
    let readSequence = 0;
    let disposed = false;
    let transitioning = false;
    let remoteTransition = false;
    let verified = false;
    let verifiedId = null;
    let expiryTimer;
    let remoteTimer;
    let channel = null;
    try {
        if (typeof BroadcastChannel !== 'undefined')
            channel = new BroadcastChannel('trada:readonly-preview');
    }
    catch { /* Focus revalidation and server request binding remain active. */ }
    const publish = (next) => {
        state = next;
        activeContext = next.context;
        for (const listener of listeners)
            listener();
    };
    const invalidate = () => {
        epoch += 1;
        readSequence += 1;
        for (const controller of requests)
            controller.abort();
        requests.clear();
    };
    const reload = () => {
        invalidate();
        publish({ ...state, pending: true });
        options.onIdentityChange?.();
        window.location.replace(window.location.pathname);
    };
    const expireIfNeeded = () => {
        if (state.context && !state.invalid && Date.parse(state.context.expiresAt) <= Date.now()) {
            invalidate();
            publish({ ...state, pending: false, invalid: true });
        }
    };
    // fetch resolves at headers. Keep the identity check around body consumption as well,
    // including cloned responses and direct streams, before any caller can commit data.
    function guardResponse(response, requestEpoch, controller, lease = { readers: 0 }) {
        lease.readers++;
        let released = false;
        const release = () => { if (!released) {
            released = true;
            if (--lease.readers === 0)
                requests.delete(controller);
        } };
        const check = () => {
            expireIfNeeded();
            if (disposed || state.pending || state.invalid || requestEpoch !== epoch)
                throw new DOMException('Identity changed', 'AbortError');
        };
        let stream;
        let streamDisturbed = false;
        return new Proxy(response, {
            get(target, property) {
                if (property === 'clone')
                    return () => {
                        check();
                        if (stream?.locked || streamDisturbed)
                            throw new TypeError('Body is already in use');
                        return guardResponse(target.clone(), requestEpoch, controller, lease);
                    };
                if (property === 'bodyUsed')
                    return streamDisturbed || target.bodyUsed;
                if (property === 'body') {
                    check();
                    if (stream !== undefined)
                        return stream;
                    if (!target.body)
                        return null;
                    let reader;
                    stream = new ReadableStream({
                        async pull(destination) {
                            try {
                                check();
                                streamDisturbed = true;
                                reader ??= target.body.getReader();
                                const chunk = await reader.read();
                                check();
                                if (chunk.done) {
                                    release();
                                    destination.close();
                                }
                                else
                                    destination.enqueue(chunk.value);
                            }
                            catch (error) {
                                release();
                                destination.error(error);
                                await reader?.cancel().catch(() => undefined);
                            }
                        },
                        async cancel(reason) { streamDisturbed = true; release(); reader ??= target.body.getReader(); await reader.cancel(reason); },
                    }, { highWaterMark: 0 });
                    return stream;
                }
                const value = Reflect.get(target, property, target);
                if (['json', 'text', 'blob', 'arrayBuffer', 'formData', 'bytes'].includes(String(property)) && typeof value === 'function') {
                    return async (...args) => {
                        try {
                            check();
                            if (stream?.locked || streamDisturbed)
                                throw new TypeError('Body is already in use');
                            const result = await Reflect.apply(value, target, args);
                            check();
                            return result;
                        }
                        finally {
                            release();
                        }
                    };
                }
                return typeof value === 'function' ? value.bind(target) : value;
            },
        });
    }
    const wrappedFetch = async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : String(input), location.href);
        if (url.origin !== location.origin || !/(?:^\/api\/|^\/trada\/[^/]+\/api\/)/.test(url.pathname) || url.pathname === endpoint) {
            return nativeFetch(input, init);
        }
        expireIfNeeded();
        if (state.pending || state.invalid)
            throw new Error('模拟身份正在校验，请稍后重试');
        const requestEpoch = epoch;
        const controller = new AbortController();
        requests.add(controller);
        const headers = new Headers(input instanceof Request ? input.headers : undefined);
        new Headers(init?.headers).forEach((value, key) => headers.set(key, value));
        headers.set('x-trada-preview-id', state.context?.id ?? 'none');
        const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
        try {
            const response = await nativeFetch(input, { ...init, headers, cache: state.context ? 'no-store' : init?.cache,
                signal: signal ? AbortSignal.any([signal, controller.signal]) : controller.signal });
            if (requestEpoch !== epoch)
                throw new DOMException('Identity changed', 'AbortError');
            if (!response.body)
                requests.delete(controller);
            return guardResponse(response, requestEpoch, controller);
        }
        catch (error) {
            requests.delete(controller);
            throw error;
        }
    };
    window.fetch = wrappedFetch;
    async function controlRequest(init, readBody = false) {
        const abort = new AbortController();
        let timeout;
        try {
            return await Promise.race([
                (async () => {
                    const response = await nativeFetch(endpoint, { credentials: 'include', cache: 'no-store', ...init, signal: abort.signal });
                    return { response, body: readBody && response.ok ? await response.json() : null };
                })(),
                new Promise((_resolve, reject) => {
                    timeout = setTimeout(() => { abort.abort(); reject(new Error('身份校验超时')); }, 15_000);
                }),
            ]);
        }
        finally {
            clearTimeout(timeout);
        }
    }
    async function refresh() {
        if (transitioning || remoteTransition || disposed)
            return;
        const sequence = ++readSequence;
        try {
            const { response, body } = await controlRequest(undefined, true);
            if (disposed || sequence !== readSequence)
                return;
            if (response.status === 401) {
                invalidate();
                publish({ ...state, pending: false, canStart: false, invalid: true, accounts: [], modules: [], error: '登录已失效，请退出模拟后重新登录' });
                return;
            }
            if (!response.ok)
                throw new Error('status unavailable');
            if (disposed || sequence !== readSequence)
                return;
            if (!body || typeof body !== 'object' || Array.isArray(body) ||
                !Object.prototype.hasOwnProperty.call(body, 'context') || !Object.prototype.hasOwnProperty.call(body, 'actor') ||
                (body.actor !== null && (!body.actor || typeof body.actor.accountId !== 'string' || !body.actor.accountId || typeof body.actor.username !== 'string' || typeof body.actor.displayName !== 'string')) ||
                typeof body.canStart !== 'boolean' || typeof body.invalid !== 'boolean' ||
                !Array.isArray(body.accounts) || !Array.isArray(body.modules) ||
                body.accounts.some((account) => !account || typeof account.accountId !== 'string' || !account.accountId ||
                    typeof account.username !== 'string' || !account.username || typeof account.displayName !== 'string') ||
                body.modules.some((key) => !MODULE_KEYS.includes(key)))
                throw new Error('invalid status envelope');
            const context = body.context ? parseReadOnlyPreviewContext(body.context, body.context.target.accountId) : null;
            if (body.context !== null && !context)
                throw new Error('invalid context');
            if (context && context.actor.accountId !== body.actor?.accountId)
                throw new Error('actor mismatch');
            const identity = JSON.stringify([body.actor?.accountId ?? null, context?.id ?? null]);
            if (verified && verifiedId !== identity) {
                reload();
                return;
            }
            verified = true;
            verifiedId = identity;
            publish({ actor: body.actor, pending: false, canStart: body.canStart, invalid: body.invalid, context, accounts: body.accounts,
                modules: body.modules, error: '' });
            clearTimeout(expiryTimer);
            if (context)
                expiryTimer = setTimeout(expireIfNeeded, Math.min(2_147_483_647, Math.max(0, Date.parse(context.expiresAt) - Date.now())));
        }
        catch {
            if (!disposed && sequence === readSequence) {
                invalidate();
                publish({ ...state, pending: false, invalid: true, error: '无法确认模拟身份，请重试或退出模拟' });
            }
        }
    }
    async function transition(method, targetAccountId) {
        if (transitioning)
            throw new Error('身份切换尚未完成');
        transitioning = true;
        invalidate();
        publish({ ...state, pending: true, error: '' });
        channel?.postMessage('changing');
        try {
            const { response } = await controlRequest({ method,
                headers: { 'Content-Type': 'application/json' }, ...(targetAccountId ? { body: JSON.stringify({ targetAccountId }) } : {}) });
            if (!response.ok)
                throw new Error('transition rejected');
            channel?.postMessage('changed');
            reload();
        }
        catch {
            const error = method === 'POST' ? '进入模拟未完成，已重新核对身份；请重试' : '退出模拟未完成，已重新核对身份；请重试';
            transitioning = false;
            publish({ ...state, pending: true, invalid: true, error });
            channel?.postMessage('recheck');
            await refresh();
            if (!state.pending)
                publish({ ...state, error: state.invalid ? '无法确认切换结果，请重新校验或退出模拟' : error });
            throw new Error(state.error || error);
        }
        finally {
            transitioning = false;
        }
    }
    const onMessage = (event) => {
        if (event.data === 'changing') {
            remoteTransition = true;
            invalidate();
            publish({ ...state, pending: true });
            clearTimeout(remoteTimer);
            remoteTimer = setTimeout(() => { remoteTransition = false; void refresh(); }, 10_000);
        }
        if (event.data === 'changed')
            reload();
        if (event.data === 'recheck') {
            clearTimeout(remoteTimer);
            remoteTransition = false;
            void refresh();
        }
    };
    const onFocus = () => { void refresh(); };
    const onPageShow = (event) => {
        if (event.persisted) {
            invalidate();
            publish({ ...state, pending: true });
            void refresh();
        }
    };
    channel?.addEventListener('message', onMessage);
    window.addEventListener('focus', onFocus);
    window.addEventListener('pageshow', onPageShow);
    void refresh();
    return {
        snapshot: () => state,
        subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
        refresh, start: (id) => transition('POST', id), exit: () => transition('DELETE'),
        dispose() {
            disposed = true;
            invalidate();
            clearTimeout(expiryTimer);
            clearTimeout(remoteTimer);
            channel?.close();
            listeners.clear();
            window.removeEventListener('focus', onFocus);
            window.removeEventListener('pageshow', onPageShow);
            if (window.fetch === wrappedFetch)
                window.fetch = nativeFetch;
            activeContext = null;
        },
    };
}
