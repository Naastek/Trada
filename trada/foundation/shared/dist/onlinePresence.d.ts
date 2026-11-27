export interface OnlinePresenceUser {
    id: string;
    name: string;
}
export interface RecentOfflinePresenceUser {
    id: string;
    name: string;
    lastOnlineAt: string;
}
export interface OnlinePresenceSnapshot {
    onlineCount: number;
    users: OnlinePresenceUser[];
    recentOfflineUsers?: RecentOfflinePresenceUser[];
}
export type OnlinePresenceHeartbeatResult = {
    status: 'ok';
    snapshot: OnlinePresenceSnapshot;
} | {
    status: 'unauthorized';
} | {
    status: 'error';
};
export declare const DEFAULT_ONLINE_PRESENCE_ENDPOINT_BASE: string;
export declare function parseOnlinePresenceSnapshot(payload: unknown): OnlinePresenceSnapshot | null;
export declare function formatExactLastOnlineTime(isoString: string): string;
export declare function formatLastOnlineTime(isoString: string, nowMs?: number): string;
export declare function sendOnlinePresenceHeartbeat({ clientId, endpointBase, fetchImpl, }: {
    clientId: string;
    endpointBase?: string;
    fetchImpl?: typeof fetch;
}): Promise<OnlinePresenceHeartbeatResult>;
export declare function sendOnlinePresenceLeave({ clientId, endpointBase, fetchImpl, sendBeaconImpl, }: {
    clientId: string;
    endpointBase?: string;
    fetchImpl?: typeof fetch;
    sendBeaconImpl?: (url: string, data?: BodyInit | null) => boolean;
}): void;
