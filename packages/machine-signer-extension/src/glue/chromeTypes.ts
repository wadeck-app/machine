// The small part of the `chrome` API this extension uses (no @types/chrome dependency). Every call site below is UNVERIFIED in a real Chrome until work
// package E5: the names follow developer.chrome.com as read for spec browser-signer-extension.md sections 4.3 and 13.

export interface ChromeSender {
  id?: string;
  origin?: string;
  url?: string;
  frameId?: number;
}

export interface ChromeEvent<F extends (...args: never[]) => unknown> {
  addListener(listener: F): void;
}

export interface ChromeApi {
  runtime: {
    id: string;
    getManifest(): { version: string; version_name?: string };
    sendMessage(message: unknown): Promise<unknown>;
    getURL(path: string): string;
    getContexts(filter: { contextTypes: string[] }): Promise<Array<{ contextType?: string; documentUrl?: string; windowId?: number }>>;
    lastError?: { message?: string };
    onMessage: ChromeEvent<(message: unknown, sender: ChromeSender, sendResponse: (reply: unknown) => void) => boolean | void>;
    onMessageExternal: ChromeEvent<(message: unknown, sender: ChromeSender, sendResponse: (reply: unknown) => void) => boolean | void>;
  };
  offscreen: {
    createDocument(options: { url: string; reasons: string[]; justification: string }): Promise<void>;
  };
  storage: {
    local: {
      get(key: string): Promise<Record<string, unknown>>;
      set(items: Record<string, unknown>): Promise<void>;
    };
  };
  windows: {
    create(details: { url: string; type: 'popup'; width: number; height: number; focused: boolean }): Promise<unknown>;
    update(windowId: number, details: { focused: boolean }): Promise<unknown>;
  };
  action: {
    openPopup(): Promise<void>;
    setBadgeText(details: { text: string }): Promise<void>;
    setIcon(details: { path: Record<string, string> }): Promise<void>;
    setTitle(details: { title: string }): Promise<void>;
  };
}

declare const chrome: ChromeApi;
export const chromeApi = (): ChromeApi => {
  if (typeof chrome === 'undefined') {
    throw new Error('this file runs inside Chrome as an extension: load the built folder from chrome://extensions');
  }
  return chrome;
};
