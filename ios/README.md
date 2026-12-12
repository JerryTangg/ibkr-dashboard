# iPhone 工程

SwiftUI / WKWebView 个人容器与本地合成网页预览。公开副本不包含任何真实站点地址、Apple 团队、签名、账户会话或个人数据。

使用前在 Fomo/NavigationPolicy.swift 把 your-private-site.chatgpt.site 替换为自己的 owner-private 站点，并保持相关导航测试使用同一目标。不要在源码中加入密码、Cookie 或机器凭证。部署与 SDK/设备配置另行完成。

macOS 上可运行 bash ios/verify-project.sh 与 bash ios/test-core.sh。前者在缺少完整 Xcode 时仅执行静态工程和语法检查，后者检查纯 Swift 导航及会话状态；二者不代表已完成 iOS SDK、真机或生产验收。
