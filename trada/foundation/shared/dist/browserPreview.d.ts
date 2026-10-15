import { type ReadOnlyPreviewContext } from './readOnlyPreview.js';
import { type ModuleKey } from './appManifest.js';
export interface BrowserPreviewState {
    actor: {
        accountId: string;
        username: string;
        displayName: string;
    } | null;
    pending: boolean;
    canStart: boolean;
    invalid: boolean;
    context: ReadOnlyPreviewContext | null;
    accounts: Array<{
        accountId: string;
        username: string;
        displayName: string;
    }>;
    modules: ModuleKey[];
    error: string;
}
export interface BrowserPreviewController {
    snapshot(): BrowserPreviewState;
    subscribe(listener: () => void): () => void;
    refresh(): Promise<void>;
    start(accountId: string): Promise<void>;
    exit(): Promise<void>;
    dispose(): void;
}
export declare function isReadOnlyPreviewActive(): boolean;
export declare function previewReadUrl(value: string): string;
/** Browser session transport only; app-owned policies decide what data may be shown. */
export declare function createBrowserPreviewController(options?: {
    onIdentityChange?: () => void;
}): BrowserPreviewController;
