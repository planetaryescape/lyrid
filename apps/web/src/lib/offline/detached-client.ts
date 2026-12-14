import type { ConvexReactClient } from "convex/react";

const unavailable = () =>
  Promise.reject(new Error("You're offline. Reconnect and try again."));

const connection = {
  hasInflightRequests: false,
  isWebSocketConnected: false,
  timeOfOldestInflightRequest: null,
  hasEverConnected: false,
  connectionCount: 0,
  connectionRetries: 0,
  inflightMutations: 0,
  inflightActions: 0,
};

export const detachedClient = {
  watchQuery: () => ({
    onUpdate: () => () => {},
    localQueryResult: () => undefined,
    localQueryLogs: () => undefined,
    journal: () => undefined,
  }),
  prewarmQuery: () => {},
  query: unavailable,
  mutation: unavailable,
  action: unavailable,
  connectionState: () => connection,
  subscribeToConnectionState: () => () => {},
} as unknown as ConvexReactClient;
