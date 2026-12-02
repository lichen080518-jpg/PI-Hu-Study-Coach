// Validates the one HTTPS origin to which the native shell grants access.
import Foundation
import Darwin

enum HuStudyServerOrigin {
    enum ValidationError: LocalizedError {
        case invalid
        case local

        var errorDescription: String? {
            switch self {
            case .invalid:
                return "请输入完整的 HTTPS 服务器地址，不要包含账号、路径、查询参数或锚点。"
            case .local:
                return "请使用服务器电脑的局域网地址，不能使用 localhost 或本机回环地址。"
            }
        }
    }

    static func parse(_ input: String) throws -> String {
        guard var parts = URLComponents(string: input.trimmingCharacters(in: .whitespacesAndNewlines)),
              parts.scheme?.lowercased() == "https", let inputHost = parts.host,
              parts.user == nil, parts.password == nil, parts.query == nil, parts.fragment == nil,
              parts.percentEncodedPath.isEmpty || parts.percentEncodedPath == "/",
              parts.port.map({ (1...65535).contains($0) }) ?? true,
              var host = canonicalHost(inputHost), !host.isEmpty,
              host.unicodeScalars.allSatisfy({ $0.isASCII }) else {
            throw ValidationError.invalid
        }
        if host.hasSuffix(".") { host.removeLast() }
        if host == "localhost" || host.hasSuffix(".localhost") || host.contains("%") {
            throw ValidationError.local
        }
        if host.contains(":") {
            var address = in6_addr()
            guard inet_pton(AF_INET6, host, &address) == 1 else { throw ValidationError.invalid }
            let bytes = withUnsafeBytes(of: &address) { Array($0) }
            let unspecified = bytes.allSatisfy { $0 == 0 }
            let loopback = bytes.prefix(15).allSatisfy { $0 == 0 } && bytes[15] == 1
            let mappedLoopback = bytes.prefix(10).allSatisfy { $0 == 0 }
                && bytes[10] == 255 && bytes[11] == 255 && bytes[12] == 127
            let mappedUnspecified = bytes.prefix(10).allSatisfy { $0 == 0 }
                && bytes[10] == 255 && bytes[11] == 255 && bytes.suffix(4).allSatisfy { $0 == 0 }
            if unspecified || loopback || mappedLoopback || mappedUnspecified { throw ValidationError.local }
        } else if host.allSatisfy({ $0.isNumber || $0 == "." }) {
            let octets = host.split(separator: ".", omittingEmptySubsequences: false)
            guard octets.count == 4, octets.allSatisfy({
                !$0.isEmpty && ($0.count == 1 || !$0.hasPrefix("0")) && (Int($0).map { (0...255).contains($0) } ?? false)
            }) else { throw ValidationError.invalid }
            if octets[0] == "127" || octets.allSatisfy({ $0 == "0" }) { throw ValidationError.local }
        } else {
            let labels = host.split(separator: ".", omittingEmptySubsequences: false)
            let numericAlias = labels.allSatisfy { label in
                label.allSatisfy(\.isNumber)
                    || (label.hasPrefix("0x") && !label.dropFirst(2).isEmpty && label.dropFirst(2).allSatisfy(\.isHexDigit))
            }
            if numericAlias { throw ValidationError.invalid }
            guard host.count <= 253, labels.allSatisfy({ label in
                !label.isEmpty && label.count <= 63 && !label.hasPrefix("-") && !label.hasSuffix("-")
                    && label.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-") }
            }) else { throw ValidationError.invalid }
        }
        parts.scheme = "https"
        parts.host = host.contains(":") ? "[\(host)]" : host
        if parts.port == 443 { parts.port = nil }
        parts.path = ""
        guard let result = parts.string, parts.url != nil else { throw ValidationError.invalid }
        return result
    }

    static func matches(_ origin: String, url: URL?) -> Bool {
        guard let expected = URLComponents(string: origin), let url,
              let actual = URLComponents(url: url, resolvingAgainstBaseURL: false),
              actual.user == nil, actual.password == nil else { return false }
        return expected.scheme == actual.scheme?.lowercased()
            && expected.host.flatMap(canonicalHost) == actual.host.flatMap(canonicalHost)
            && effectivePort(expected) == effectivePort(actual)
    }

    static func matches(_ origin: String, scheme: String, host: String, port: Int) -> Bool {
        guard let expected = URLComponents(string: origin) else { return false }
        let actualPort = port == 0 ? (scheme == "https" ? 443 : 0) : port
        return expected.scheme == scheme && expected.host.flatMap(canonicalHost) == canonicalHost(host)
            && effectivePort(expected) == actualPort
    }

    private static func effectivePort(_ parts: URLComponents) -> Int {
        parts.port ?? (parts.scheme?.lowercased() == "https" ? 443 : 0)
    }

    private static func canonicalHost(_ input: String) -> String? {
        var host = input.lowercased()
        if host.hasPrefix("[") && host.hasSuffix("]") { host = String(host.dropFirst().dropLast()) }
        if host.contains(":") {
            var address = in6_addr()
            guard inet_pton(AF_INET6, host, &address) == 1 else { return nil }
            var output = [CChar](repeating: 0, count: Int(INET6_ADDRSTRLEN))
            guard inet_ntop(AF_INET6, &address, &output, socklen_t(INET6_ADDRSTRLEN)) != nil else { return nil }
            return String(cString: output)
        }
        return host
    }
}
