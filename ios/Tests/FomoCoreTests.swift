import Foundation

@main
enum FomoCoreTests {
    static func main() {
        var tests = Checks()
        testNavigation(&tests)
        testPageFailures(&tests)
        testReadOnlyRetry(&tests)
        testBridge(&tests)
        testDeviceAccess(&tests)
        print("\(tests.total) checks, \(tests.failures.count) failures")
        for failure in tests.failures { print(failure) }
        if !tests.failures.isEmpty { exit(1) }
    }

    private static func testNavigation(_ tests: inout Checks) {
        let site = FomoNavigation.siteOrigin
        let cases: [(String, FomoNavigation.Destination)] = [
            (site + "/", .site),
            (site + ":443/positions?view=all#top", .site),
            ("https://\(FomoNavigation.siteHost.uppercased())/", .site),
            (site + ":444/", .blocked),
            (site + ":0/", .blocked),
            (site + "./", .blocked),
            (site + ".example.org/", .blocked),
            ("https://other.\(FomoNavigation.siteHost)/", .blocked),
            ("https://user@\(FomoNavigation.siteHost)/", .blocked),
            ("https://\(FomoNavigation.siteHost)@news.example.org/", .blocked),
            ("http://\(FomoNavigation.siteHost)/", .blocked),
            ("/positions", .blocked),
            ("about:blank", .blocked),
            ("file:///tmp/sample", .blocked),
            ("fomo://login/callback", .blocked),
            ("javascript:void(0)", .blocked),
            ("https://chatgpt.com/auth/login?state=synthetic", .login),
            ("https://chatgpt.com/auth/callback", .login),
            ("https://auth.openai.com:443/api/accounts/authorize", .login),
            ("https://auth.openai.com/api/accounts/oauth/token", .blocked),
            ("https://auth.openai.com/log-in/password", .login),
            ("https://auth.openai.com/api/accounts/authorize/other", .blocked),
            ("https://auth.openai.com/log-in%2Fpassword", .blocked),
            ("https://auth.openai.com/other/../api/accounts/authorize", .blocked),
            ("https://auth.openai.com:444/api/accounts/authorize", .blocked),
            ("https://auth.openai.com.example.org/api/accounts/authorize", .blocked),
        ]
        for (index, entry) in cases.enumerated() {
            tests.expect(FomoNavigation.destination(for: URL(string: entry.0)) == entry.1,
                         "main navigation case \(index + 1)")
        }
        tests.expect(FomoNavigation.destination(for: nil) == .blocked, "a missing URL is blocked")
        tests.expect(FomoNavigation.isSiteLogin(URL(string: site + "/signin-with-chatgpt?state=test")),
                     "same-site platform sign-in is recognized")
        tests.expect(FomoNavigation.isSiteLogin(URL(string: site + "/signout-with-chatgpt?return_to=/")),
                     "same-site platform sign-out is recognized")
        tests.expect(!FomoNavigation.isSiteLogin(URL(string: site + "/signin-with-chatgpt-extra")),
                     "same-site platform sign-in matches the exact path")

        let news = URL(string: "https://news.example.org/story?t=1#latest")
        tests.expect(FomoNavigation.destination(for: news) == .blocked, "offsite redirects are blocked")
        tests.expect(FomoNavigation.destination(for: news, linkedFromSite: true) == .externalLink,
                     "a clicked news link can ask to open externally")
        tests.expect(FomoNavigation.destination(for: news, linkedFromSite: true, inLoginFlow: true) == .blocked,
                     "login flows block unknown destinations even for links")
        for url in ["https://accounts.google.com/o/oauth2/auth", "https://chatgpt.com/auth/unknown",
                    "https://other.chatgpt.site/", "http://news.example.org/story", "mailto:sample@example.org"] {
            tests.expect(FomoNavigation.destination(for: URL(string: url), linkedFromSite: true) == .blocked,
                         "unsupported sign-in and insecure links are refused")
        }
    }

    private static func testPageFailures(_ tests: inout Checks) {
        let failures: [(Int, PageProblem?)] = [
            (NSURLErrorNotConnectedToInternet, .offline), (NSURLErrorDataNotAllowed, .offline),
            (NSURLErrorNetworkConnectionLost, .disconnected), (NSURLErrorTimedOut, .timeout),
            (NSURLErrorCancelled, nil), (NSURLErrorSecureConnectionFailed, .loadFailed),
        ]
        for (code, wanted) in failures {
            let error = NSError(domain: NSURLErrorDomain, code: code)
            tests.expect(PageProblem.network(error) == wanted, "network error \(code)")
        }
        tests.expect(PageProblem.network(NSError(domain: "other", code: NSURLErrorTimedOut)) == .loadFailed,
                     "different domains do not inherit URL error semantics")
        let responses: [(Int, PageProblem?)] = [
            (200, nil), (302, nil), (401, nil), (403, nil), (404, .loadFailed), (408, .timeout),
            (429, .serviceUnavailable), (503, .serviceUnavailable), (504, .timeout),
        ]
        for (status, wanted) in responses {
            tests.expect(PageProblem.http(status) == wanted, "HTTP status \(status)")
        }
    }

    private static func testReadOnlyRetry(_ tests: inout Checks) {
        let home = FomoNavigation.home
        func site(_ path: String) -> URL { URL(string: FomoNavigation.siteOrigin + path)! }
        let safe: [(String, String)] = [
            ("/", "/"), ("/?view=analysis", "/?view=analysis"),
            ("/?via=chart&snapshot=private&returnId=private", "/?view=analysis"),
            ("/positions?account=private#secret", "/positions"), ("/options", "/options"),
            ("/watchlist", "/watchlist"), ("/more", "/more"),
            ("/reports?report=private&token=private", "/reports"),
            ("/data?from=reports&returnTo=private#report-connection", "/data?from=reports#report-connection"),
            ("/cash?from=overview", "/cash/transactions?from=overview"),
            ("/cash/transactions?from=more", "/cash/transactions?from=more"),
            ("/cash/transactions?from=more&from=positions", "/cash/transactions"),
            ("/watchlist/NASDAQ%3AAAPL/research?tab=quotes&secret=private", "/watchlist/NASDAQ%3AAAPL/research?tab=quotes"),
            ("/watchlist/HK%3A00700/research?tab=calls&mode=annual", "/watchlist/HK%3A00700/research?tab=calls&mode=annual"),
            ("/watchlist/SH%3A600519/research?statement=cash&tab=invalid", "/watchlist/SH%3A600519/research?statement=cash"),
        ]
        for (index, paths) in safe.enumerated() {
            tests.expect(FomoNavigation.recoveryPage(site(paths.0)) == site(paths.1), "read-only route \(index)")
        }
        let unsafe = [
            "/api/v1/data", "/signin-with-chatgpt?state=private", "/signout-with-chatgpt",
            "/auth/callback", "/unknown", "/data/../positions", "/reports%2Ftoken",
            "/watchlist/NASDAQ%3AAAPL%2Fextra/research", "/watchlist/other/research",
        ].map(site) + [URL(string: "https://other.example.org/positions")!,
                      URL(string: "https://chatgpt.com/auth/login")!]
        for (index, url) in unsafe.enumerated() {
            tests.expect(FomoNavigation.recoveryPage(url) == nil, "unsupported retry path \(index)")
        }

        var recovery = PageRecovery()
        let signedIn = URLRequest(url: site("/options"))
        recovery.begin(signedIn, inLoginFlow: false)
        recovery.locationChanged(site("/reports"))
        tests.expect(recovery.page == home, "pending requests cannot choose the recovery page")
        recovery.commit(signedIn.url, siteDocument: true)
        tests.expect(recovery.page == signedIn.url, "approved document commits the recovery page")
        recovery.locationChanged(site("/cash/transactions?from=positions&token=private"))
        recovery.locationChanged(nil)
        recovery.stop(.processExited)
        recovery.locationChanged(site("/more"))
        tests.expect(recovery.page == site("/cash/transactions?from=positions"), "SPA page survives process exit and late events")
        let retry = recovery.request
        tests.expect(retry.httpMethod == "GET" && retry.httpBody == nil && retry.httpBodyStream == nil,
                     "retry is a new GET")
        tests.expect(retry.cachePolicy == .reloadIgnoringLocalCacheData && retry.timeoutInterval == 30,
                     "retry ignores cached content and sets a finite timeout")
        recovery.begin(retry, inLoginFlow: false)
        recovery.stop(.timeout)
        tests.expect(recovery.page == retry.url, "a timeout keeps the prior safe page")
        for problem in [PageProblem.blockedNavigation, .unsupportedContent] {
            recovery.begin(signedIn, inLoginFlow: false)
            recovery.commit(signedIn.url, siteDocument: true)
            recovery.stop(problem)
            tests.expect(recovery.page == home, "blocked or unsupported navigation resets to overview")
        }
        for method in ["POST", "PATCH", "DELETE", "GET"] {
            var write = signedIn
            write.httpMethod = method
            write.httpBody = Data("synthetic".utf8)
            recovery.begin(write, inLoginFlow: false)
            recovery.commit(signedIn.url, siteDocument: true)
            recovery.locationChanged(site("/reports"))
            tests.expect(recovery.page == home && recovery.request.httpBody == nil, "no form replay for \(method)")
        }
        recovery.begin(signedIn, inLoginFlow: false)
        recovery.commit(signedIn.url, siteDocument: false)
        tests.expect(recovery.page == home, "authentication documents are not recoverable")
        recovery.begin(signedIn, inLoginFlow: true)
        recovery.commit(signedIn.url, siteDocument: true)
        tests.expect(recovery.page == home, "login redirects cannot provide a retry URL")
    }

    private static func testBridge(_ tests: inout Checks) {
        tests.expect(FomoNavigation.userAgentSuffix == "FomoIOS/1", "user agent contract")
        tests.expect(FomoNavigation.bridgeName == "fomoNavigation", "handler name contract")
        tests.expect(FomoTab.allCases.map(\.rawValue) == ["overview", "positions", "watchlist", "options", "more"],
                     "the five tab keys and their order")
        tests.expect(FomoTab.allCases.map(\.title) == ["总览", "持仓", "自选", "期权", "更多"], "the five tab titles")
        tests.expect(FomoTab.allCases.map(\.symbol) == ["house.fill", "briefcase.fill", "star.fill", "square.stack.3d.up.fill", "ellipsis"],
                     "the five tab symbols")

        let host = FomoNavigation.siteHost
        func receive(_ body: Any, main: Bool = true, scheme: String = "https", host: String = host, port: Int? = nil)
            -> FomoNavigation.Selection? {
            FomoNavigation.selection(from: body, isMainFrame: main, scheme: scheme, host: host, port: port)
        }

        for tab in FomoTab.allCases {
            tests.expect(receive(tab.rawValue) == .tab(tab), "recognized bridge tab \(tab.rawValue)")
        }
        tests.expect(receive("hidden") == .hidden, "the web page can hide the tabs")
        tests.expect(receive("overview", port: 443) == .tab(.overview), "default HTTPS origin port matches")
        tests.expect(receive("overview", main: false) == nil, "same-origin child frame cannot select a tab")
        tests.expect(receive("overview", scheme: "http") == nil, "insecure origin cannot select a tab")
        tests.expect(receive("overview", host: "auth.openai.com") == nil, "login origin cannot select a tab")
        tests.expect(receive("overview", host: host + ".example.org") == nil, "lookalike origin cannot select a tab")
        tests.expect(receive("overview", port: 8443) == nil, "nondefault origin port cannot select a tab")
        for payload: Any in ["Overview", "overview ", "/positions", "https://example.org/", "", ["overview"],
                            ["key": "overview"], NSNumber(value: 1), NSNull()] {
            tests.expect(receive(payload) == nil, "bridge rejects unsupported string or a non-string body")
        }
    }

    private static func testDeviceAccess(_ tests: inout Checks) {
        var access = DeviceAccess()
        tests.expect(!access.canReveal, "cold start masks the site")
        tests.expect(access.beginVerification() == nil, "only an active scene starts verification")
        access.updatePhase(.active)
        tests.expect(!access.canReveal, "activation alone stays locked")
        guard let first = access.beginVerification() else {
            tests.expect(false, "an unlock attempt starts when active")
            return
        }
        tests.expect(access.isVerifying, "verification is in flight until the system replies")
        tests.expect(access.beginVerification() == nil, "a second prompt cannot start concurrently")
        access.updatePhase(.inactive)
        tests.expect(access.isVerifying && !access.canReveal, "system prompt inactivity keeps the attempt and hides content")
        tests.expect(access.finishVerification(first, succeeded: true), "the first valid result is accepted while inactive")
        tests.expect(!access.canReveal && !access.isVerifying, "success stays covered until active")
        access.updatePhase(.active)
        tests.expect(access.canReveal, "verified active scene shows content")
        access.updatePhase(.inactive)
        tests.expect(!access.canReveal, "ordinary inactivity covers existing content")
        access.updatePhase(.active)
        tests.expect(access.canReveal, "temporary interruptions preserve verification")
        access.updatePhase(.background)
        tests.expect(!access.canReveal, "background clears existing verification")
        access.updatePhase(.active)
        tests.expect(!access.canReveal, "returning after background requires a new unlock")
        guard let second = access.beginVerification() else {
            tests.expect(false, "a fresh unlock attempt starts after return")
            return
        }
        access.updatePhase(.background)
        tests.expect(!access.isVerifying, "background cancels an in-flight verification")
        tests.expect(!access.finishVerification(second, succeeded: true), "a late success cannot unlock a backgrounded scene")
        access.updatePhase(.active)
        guard let third = access.beginVerification() else {
            tests.expect(false, "unlock can restart after cancellation")
            return
        }
        tests.expect(!access.finishVerification(second, succeeded: true), "an old callback cannot finish a newer attempt")
        tests.expect(access.finishVerification(third, succeeded: false), "failed verification is handled")
        tests.expect(!access.canReveal && !access.isVerifying, "verification failure stays locked and allows retry")
        tests.expect(access.beginVerification() != nil, "another attempt can follow a failure")
    }

    private struct Checks {
        var total = 0
        var failures: [String] = []

        mutating func expect(_ condition: Bool, _ description: String, line: UInt = #line) {
            total += 1
            if !condition { failures.append("line \(line): \(description)") }
        }
    }
}
