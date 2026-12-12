import WebKit

@MainActor
enum NavigationBridge {
    private static let world = WKContentWorld.world(name: "FomoNavigation")
    private static let event = "fomo:bridge:"
    private static let originGuard = "if (window !== window.top || location.origin !== '\(FomoNavigation.siteOrigin)') return;"
    private static let keys = (FomoTab.allCases.map(\.rawValue) + ["hidden"])
        .map { "'\($0)'" }.joined(separator: ", ")

    static func install(on controller: WKUserContentController, handler: any WKScriptMessageHandler) {
        // The real handler is confined to the isolated world. The DOM carries only fixed events.
        controller.add(handler, contentWorld: world, name: FomoNavigation.bridgeName)
        controller.addUserScript(script(in: world, body: """
            const handler = window.webkit.messageHandlers.\(FomoNavigation.bridgeName);
            let selection;
            for (const key of [\(keys)]) {
                window.addEventListener('\(event)' + key, () => {
                    selection = key;
                    handler.postMessage(key);
                });
            }
            window.addEventListener('pageshow', () => {
                if (selection !== undefined) handler.postMessage(selection);
            });
            """))
        controller.addUserScript(script(in: .page, body: """
            const keys = new Set([\(keys)]);
            const webkit = window.webkit ?? {};
            const handlers = webkit.messageHandlers ?? {};
            Object.defineProperty(handlers, '\(FomoNavigation.bridgeName)', {
                value: Object.freeze({ postMessage(value) {
                    if (typeof value === 'string' && keys.has(value)) {
                        window.dispatchEvent(new Event('\(event)' + value));
                    }
                } })
            });
            if (!webkit.messageHandlers) Object.defineProperty(webkit, 'messageHandlers', {value: handlers});
            if (!window.webkit) Object.defineProperty(window, 'webkit', {value: webkit});
            """))
    }

    static func send(_ tab: FomoTab, to webView: WKWebView) {
        webView.callAsyncJavaScript("""
            \(originGuard)
            window.dispatchEvent(new CustomEvent('fomo:navigate', {detail: key}));
            """, arguments: ["key": tab.rawValue], in: nil, in: .page, completionHandler: nil)
    }

    // Write one fixed DOM hint from the isolated world. Recheck the path at
    // execution time because WKWebView may already be displaying a new page.
    static func apply(_ update: DocumentText.Update, to webView: WKWebView,
                      completion: @escaping @MainActor (Bool) -> Void) {
        webView.callAsyncJavaScript("""
            \(originGuard)
            if (location.pathname !== path || revision <= (window.fomoTextRevision ?? 0)) return false;
            window.fomoTextRevision = revision;
            const setSize = () => {
                if (location.pathname === path && window.fomoTextRevision === revision) {
                    document.documentElement.dataset.fomoText = size;
                }
            };
            if (document.documentElement) {
                setSize();
            } else {
                const observer = new MutationObserver(() => {
                    if (!document.documentElement) return;
                    observer.disconnect();
                    setSize();
                });
                observer.observe(document, {childList: true});
            }
            return true;
            """, arguments: ["path": update.path, "size": update.size.rawValue, "revision": update.revision],
            in: nil, in: world) { result in
                completion((try? result.get()) as? Bool == true)
            }
    }

    private static func script(in world: WKContentWorld, body: String) -> WKUserScript {
        WKUserScript(source: """
            (() => {
                \(originGuard)
                \(body)
            })();
            """, injectionTime: .atDocumentStart, forMainFrameOnly: true, in: world)
    }
}
