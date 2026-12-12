import Foundation

enum FomoTab: String, CaseIterable, Identifiable {
    case overview, positions, watchlist, options, more

    var id: String { rawValue }

    var title: String {
        switch self {
        case .overview: "总览"
        case .positions: "持仓"
        case .watchlist: "自选"
        case .options: "期权"
        case .more: "更多"
        }
    }

    var symbol: String {
        switch self {
        case .overview: "house.fill"
        case .positions: "briefcase.fill"
        case .watchlist: "star.fill"
        case .options: "square.stack.3d.up.fill"
        case .more: "ellipsis"
        }
    }
}

// A presentation hint only. Never add these values to the incoming tab protocol.
enum FomoTextSize: String, CaseIterable {
    case standard, large, accessibility

    init(largerThanDefault: Bool, accessibility: Bool) {
        self = accessibility ? .accessibility : (largerThanDefault ? .large : .standard)
    }
}

// Only a committed app document can receive a setting. Do not copy URL queries,
// fragments or an exact system font size into any script.
struct DocumentText {
    struct Update {
        let size: FomoTextSize
        let path: String
        let revision: Int
    }

    var size: FomoTextSize = .standard
    private var revision = 0
    private var applied: FomoTextSize?

    mutating func reset() {
        revision += 1
        applied = nil
    }

    mutating func prepare(for url: URL?, committed: Bool, login: Bool, revealed: Bool) -> Update? {
        guard revealed, committed, !login, applied != size,
              FomoNavigation.recoveryPage(url) != nil, let url,
              let path = URLComponents(url: url, resolvingAgainstBaseURL: false)?.percentEncodedPath
        else { return nil }
        revision += 1
        // A pending update can replace the old size even if the user immediately
        // switches back, so the old value is no longer a valid shortcut.
        applied = nil
        return Update(size: size, path: path.isEmpty ? "/" : path, revision: revision)
    }

    mutating func finish(_ update: Update, succeeded: Bool) -> Bool {
        guard update.revision == revision, update.size == size else { return false }
        if succeeded { applied = size }
        return true
    }
}

enum FomoNavigation {
    static let siteHost = "your-private-site.chatgpt.site"
    static let siteOrigin = "https://\(siteHost)"
    static let home = URL(string: siteOrigin + "/")!
    static let bridgeName = "fomoNavigation"
    static let userAgentSuffix = "FomoIOS/1"

    enum Destination: Equatable {
        case site, login, externalLink, blocked
    }

    enum Selection: Equatable {
        case tab(FomoTab)
        case hidden
    }

    // These platform pages are the only cross-origin routes rendered in the main frame.
    private static let loginPaths: [String: Set<String>] = [
        "chatgpt.com": ["/auth/login", "/auth/callback"],
        "auth.openai.com": [
            "/api/accounts/authorize", "/log-in", "/log-in/password", "/email-verification",
            "/log-in/email-otp", "/select-account", "/continue",
        ],
    ]

    private static let loginDomains = [
        "openai.com", "chatgpt.com", "chatgpt.site", "accounts.google.com",
        "appleid.apple.com", "login.live.com", "login.microsoftonline.com",
    ]

    static func isSiteOrigin(scheme: String, host: String, port: Int?) -> Bool {
        scheme.lowercased() == "https" && host.lowercased() == siteHost && (port ?? 443) == 443
    }

    static func isSite(_ url: URL?) -> Bool {
        guard let parts = secureComponents(url), let host = parts.host else { return false }
        return isSiteOrigin(scheme: "https", host: host, port: parts.port)
    }

    static func isSiteLogin(_ url: URL?) -> Bool {
        guard isSite(url), let path = secureComponents(url)?.percentEncodedPath else { return false }
        return path == "/signin-with-chatgpt" || path == "/signout-with-chatgpt"
    }

    // Reconstruct a read-only app page. Never copy an arbitrary URL, query,
    // account identifier, snapshot, callback state or credential into a retry.
    static func recoveryPage(_ url: URL?) -> URL? {
        guard isSite(url), let source = secureComponents(url) else { return nil }
        var page = URLComponents()
        page.scheme = "https"
        page.host = siteHost
        let path = source.percentEncodedPath
        page.percentEncodedPath = path
        func option(_ key: String, _ allowed: Set<String>) -> URLQueryItem? {
            let values = source.queryItems?.filter { $0.name == key }
            guard values?.count == 1, let value = values?.first?.value, allowed.contains(value) else { return nil }
            return URLQueryItem(name: key, value: value)
        }
        switch path {
        case "", "/":
            page.path = "/"
            if option("view", ["analysis"]) != nil || option("via", ["chart"]) != nil {
                page.queryItems = [URLQueryItem(name: "view", value: "analysis")]
            }
        case "/positions", "/options", "/watchlist", "/reports", "/more":
            break
        case "/cash", "/cash/transactions":
            page.path = "/cash/transactions"
            if let from = option("from", ["overview", "more", "positions"]) { page.queryItems = [from] }
        case "/data":
            if let from = option("from", ["reports"]) { page.queryItems = [from] }
            if source.percentEncodedFragment == "report-connection" { page.fragment = "report-connection" }
        default:
            // A research path contains just a public listing (venue and ticker).
            let listing = #"^/watchlist/[A-Z]{2,10}(%3[Aa]|:)[A-Z0-9][A-Z0-9.\-]{0,15}/research$"#
            guard path.range(of: listing, options: .regularExpression) != nil else { return nil }
            let selection = [
                option("tab", ["quotes", "financials", "calls"]),
                option("mode", ["annual", "quarterly", "cumulative"]),
                option("statement", ["highlights", "income", "balance", "cash"]),
            ].compactMap { $0 }
            if !selection.isEmpty { page.queryItems = selection }
        }
        return page.url
    }

    static func destination(
        for url: URL?, linkedFromSite: Bool = false, inLoginFlow: Bool = false
    ) -> Destination {
        guard let parts = secureComponents(url), let host = parts.host?.lowercased() else {
            return .blocked
        }
        if host == siteHost { return .site }
        if loginPaths[host]?.contains(parts.percentEncodedPath) == true { return .login }
        let loginHost = loginDomains.contains { host == $0 || host.hasSuffix("." + $0) }
        return linkedFromSite && !inLoginFlow && !loginHost ? .externalLink : .blocked
    }

    static func selection(
        from body: Any, isMainFrame: Bool, scheme: String, host: String, port: Int?
    ) -> Selection? {
        guard isMainFrame, isSiteOrigin(scheme: scheme, host: host, port: port),
              let value = body as? String else { return nil }
        if value == "hidden" { return .hidden }
        return FomoTab(rawValue: value).map(Selection.tab)
    }

    private static func secureComponents(_ url: URL?) -> URLComponents? {
        guard let url, url.baseURL == nil,
              let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
              parts.scheme?.lowercased() == "https", let host = parts.host, !host.isEmpty, !host.hasSuffix("."),
              parts.user == nil, parts.password == nil, (parts.port ?? 443) == 443 else {
            return nil
        }
        return parts
    }
}

enum PageProblem: Equatable {
    case offline, disconnected, timeout, serviceUnavailable, loadFailed
    case blockedNavigation, unsupportedContent, processExited

    static func network(_ error: NSError) -> Self? {
        guard error.domain == NSURLErrorDomain else { return .loadFailed }
        switch error.code {
        case NSURLErrorCancelled: return nil
        case NSURLErrorNotConnectedToInternet, NSURLErrorDataNotAllowed: return .offline
        case NSURLErrorNetworkConnectionLost: return .disconnected
        case NSURLErrorTimedOut: return .timeout
        default: return .loadFailed
        }
    }

    static func http(_ status: Int) -> Self? {
        switch status {
        case ..<400, 401, 403: nil // Let the existing sign-in flow handle 401 and 403.
        case 408, 504: .timeout
        case 429, 500...599: .serviceUnavailable
        default: .loadFailed
        }
    }
}

// Session memory only. A pending navigation cannot overwrite the last page
// until WebKit commits the approved main document. A write or login clears it.
struct PageRecovery {
    private enum Phase { case idle, pending, committed }
    private var phase: Phase = .idle
    private(set) var page = FomoNavigation.home

    mutating func begin(_ request: URLRequest, inLoginFlow: Bool) {
        guard !inLoginFlow, request.httpMethod == "GET", request.httpBody == nil,
              request.httpBodyStream == nil, FomoNavigation.recoveryPage(request.url) != nil else {
            self = PageRecovery()
            return
        }
        phase = .pending
    }

    mutating func commit(_ url: URL?, siteDocument: Bool) {
        guard phase == .pending, siteDocument, let url = FomoNavigation.recoveryPage(url) else {
            self = PageRecovery()
            return
        }
        phase = .committed
        page = url
    }

    mutating func locationChanged(_ url: URL?) {
        guard phase == .committed, let url else { return }
        guard let safe = FomoNavigation.recoveryPage(url) else {
            self = PageRecovery()
            return
        }
        page = safe
    }

    mutating func stop(_ problem: PageProblem) {
        phase = .idle
        if problem == .blockedNavigation || problem == .unsupportedContent { page = FomoNavigation.home }
    }

    var request: URLRequest {
        URLRequest(url: page, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 30)
    }
}
