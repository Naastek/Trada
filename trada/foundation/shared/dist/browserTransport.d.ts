export { createBrowserPreviewController, isReadOnlyPreviewActive, previewReadUrl, type BrowserPreviewController, type BrowserPreviewState } from './browserPreview.js';
export interface BrowserTransportError extends Error {
    status: number;
}
export interface BrowserTransportErrorContext {
    path: string;
    init?: RequestInit;
    response: Response;
    body: unknown;
    message: string;
}
export interface BrowserTransportOptions {
    apiBasePath: string;
    fetchImpl?: typeof fetch;
    credentials?: RequestCredentials;
    jsonContentType?: 'always' | 'when-body';
    pathMode?: 'api-prefix' | 'relative';
    defaultErrorMessage?: string;
    ignoreErrorBodyOn5xx?: boolean;
    sanitizeErrorMessages?: boolean;
    getHeaders?: (path: string, init?: RequestInit) => HeadersInit | undefined;
    shouldNotifySessionExpired?: (path: string, response: Response) => boolean;
    onSessionExpired?: (path: string) => void;
    onErrorResponse?: (context: BrowserTransportErrorContext) => Error | void;
}
export interface BrowserTransport {
    apiUrl(path: string): string;
    requestRaw(path: string, init?: RequestInit, fallbackErrorMessage?: string): Promise<Response>;
    requestJson<T>(path: string, init?: RequestInit): Promise<T>;
    requestBlob(path: string, init?: RequestInit, fallbackErrorMessage?: string): Promise<Blob>;
    downloadFile(path: string, fallbackName: string, init?: RequestInit): Promise<void>;
}
export declare function sanitizeErrorMessage(value: unknown, fallback?: string): string;
export declare function requestErrorMessage(error: unknown, fallback?: string): string;
export declare function parseContentDispositionFilename(disposition: string | null, fallbackName: string): string;
export declare function downloadBlob(blob: Blob, filename: string): void;
export declare function downloadResponseBlob(response: Response, fallbackName: string): Promise<void>;
export declare function requestErrorStatus(error: unknown): number | null;
export declare function createBrowserTransport({ apiBasePath, fetchImpl, credentials, jsonContentType, pathMode, defaultErrorMessage, ignoreErrorBodyOn5xx, sanitizeErrorMessages, getHeaders, shouldNotifySessionExpired, onSessionExpired, onErrorResponse, }: BrowserTransportOptions): BrowserTransport;
