export interface OnlinePresenceUser {
    id: string;
    name: string;
}
export interface OnlinePresenceSnapshot {
    onlineCount: number;
    users: OnlinePresenceUser[];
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
