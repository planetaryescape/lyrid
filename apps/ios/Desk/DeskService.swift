import Foundation

enum LoginFailure: String, LocalizedError {
  case challenge = "Enter your authenticator code."
  case rejected = "Couldn’t sign in. Check your email and password."
  case code = "Check your code and try again."
  case wait = "Too many attempts. Wait a minute and try again."
  var errorDescription: String? { rawValue }
}

enum DeskService {
  struct SignIn: Decodable { let twoFactorRedirect: Bool? }
  static func verify(code: String, recovery: Bool) async throws {
    let route = recovery ? "verify-backup-code" : "verify-totp"
    _ = try await request(site + "/api/auth/two-factor/" + route, body: ["code": code])
  }

  struct Item: Decodable {
    let _id: String
    let title: String
    let url: String
    let author: String?
    let content: String?
    var contentHtml: String? = nil
  }
  struct Response: Decodable { let value: [Item]? }
  struct Token: Decodable { let token: String }
  struct Metadata: Decodable { let issuer: URL }
  static let site = "https://reader.bhekani.com"
  static let session = URLSession(configuration: .ephemeral)

  static func request(_ url: String, body: [String: Any]? = nil, bearer: String? = nil) async throws
    -> Data
  {
    guard let address = URL(string: url) else { throw ReaderError.service }
    var request = URLRequest(url: address)
    if let body {
      request.httpMethod = "POST"
      request.httpBody = try JSONSerialization.data(withJSONObject: body)
      request.setValue("application/json", forHTTPHeaderField: "Content-Type")
      request.setValue(site, forHTTPHeaderField: "Origin")
    }
    if let bearer { request.setValue("Bearer " + bearer, forHTTPHeaderField: "Authorization") }
    let (data, response) = try await session.data(for: request)
    guard let http = response as? HTTPURLResponse else { throw ReaderError.service }
    if http.statusCode == 429 { throw LoginFailure.wait }
    if http.statusCode >= 400 && http.statusCode < 500 {
      if url.contains("/two-factor/") { throw LoginFailure.code }
      if url.contains("/sign-in/") { throw LoginFailure.rejected }
    }
    if [401, 403].contains(http.statusCode) { throw ReaderError.login }
    guard http.statusCode == 200 else { throw ReaderError.service }
    return data
  }

  static func unread(email: String, password: String) async throws -> [Item] {
    if !email.isEmpty {
      let login = try await request(
        site + "/api/auth/sign-in/email", body: ["email": email, "password": password])
      if try JSONDecoder().decode(SignIn.self, from: login).twoFactorRedirect == true {
        throw LoginFailure.challenge
      }
    }
    let decoder = JSONDecoder()
    let metadata = try await request(site + "/api/auth/convex/.well-known/openid-configuration")
    guard let host = try decoder.decode(Metadata.self, from: metadata).issuer.host(),
      host.hasSuffix(".convex.site")
    else { throw ReaderError.service }
    let auth = try await request(site + "/api/auth/convex/token")
    let token = try decoder.decode(Token.self, from: auth).token
    let data = try await request(
      "https://" + host.dropLast(4) + "cloud/api/query",
      body: ["path": "articles:listUnread", "args": [String: String](), "format": "json"],
      bearer: token)
    guard let articles = try decoder.decode(Response.self, from: data).value else {
      throw ReaderError.service
    }
    return articles
  }
}
