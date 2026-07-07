export interface BrowserNavigationRequest {
    method?: string | null;
    accept?: string | null;
    secFetchDest?: string | null;
    requestedWith?: string | null;
}
export declare function isBrowserHtmlNavigationRequest({ method, accept, secFetchDest, requestedWith, }: BrowserNavigationRequest): boolean;
