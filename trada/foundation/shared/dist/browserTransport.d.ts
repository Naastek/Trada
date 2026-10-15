export { createBrowserPreviewController, isReadOnlyPreviewActive, previewReadUrl, type BrowserPreviewController, type BrowserPreviewState } from './browserPreview.js';
export interface BrowserTransportError extends Error {
    status: number;
}
export interface BrowserTransportOptions {
    apiBasePath: string;
    fetchImpl?: typeof fetch;
    jsonContentType?: 'always' | 'when-body';
    onSessionExpired?: () => void;
}
export interface BrowserTransport {
    apiUrl(path: string): string;
    requestJson<T>(path: string, init?: RequestInit): Promise<T>;
}
export declare function requestErrorStatus(error: unknown): number | null;
export declare function createBrowserTransport({ apiBasePath, fetchImpl, jsonContentType, onSessionExpired, }: BrowserTransportOptions): BrowserTransport;
