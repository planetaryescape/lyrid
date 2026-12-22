import AuthenticationServices
import CryptoKit
import Foundation
import Security
import UIKit

enum BrowserPasskeyError: Error, Equatable {
  case cancelled
  case unsupportedServer
  case invalidCallback
  case serverChanged
  case presentationUnavailable
}

struct PasskeyHandoff: Equatable, Sendable {
  static let callbackScheme = "lyrid"
  static let callbackHost = "auth-callback"

  let state: String
  let verifier: String
  let challenge: String

  init(state: String? = nil, verifier: String? = nil) {
    let resolvedState = state ?? Self.randomToken()
    let resolvedVerifier = verifier ?? Self.randomToken()
    self.state = resolvedState
    self.verifier = resolvedVerifier
    self.challenge = Self.s256Challenge(for: resolvedVerifier)
  }

  static func randomToken(byteCount: Int = 32) -> String {
    var bytes = [UInt8](repeating: 0, count: byteCount)
    _ = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
    return base64Url(Data(bytes))
  }

  static func s256Challenge(for verifier: String) -> String {
    let digest = SHA256.hash(data: Data(verifier.utf8))
    return base64Url(Data(digest))
  }

  private static func base64Url(_ data: Data) -> String {
    data.base64EncodedString()
      .replacingOccurrences(of: "+", with: "-")
      .replacingOccurrences(of: "/", with: "_")
      .replacingOccurrences(of: "=", with: "")
  }

  func signInURL(for server: ReaderServer) -> URL {
    server.root.appending(path: "ios/sign-in").appending(queryItems: [
      URLQueryItem(name: "state", value: state),
      URLQueryItem(name: "challenge", value: challenge),
    ])
  }

  func extractCode(from callbackURL: URL) -> String? {
    guard let parts = URLComponents(url: callbackURL, resolvingAgainstBaseURL: false),
      parts.scheme?.lowercased() == Self.callbackScheme,
      parts.host?.lowercased() == Self.callbackHost,
      let items = parts.queryItems
    else { return nil }
    let returnedState = items.first(where: { $0.name == "state" })?.value
    let code = items.first(where: { $0.name == "code" })?.value
    guard returnedState == state, let code, (32...128).contains(code.count) else {
      return nil
    }
    let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-_"))
    guard code.unicodeScalars.allSatisfy(allowed.contains) else { return nil }
    return code
  }
}

@MainActor final class BrowserPasskeySession: NSObject,
  ASWebAuthenticationPresentationContextProviding
{
  private var session: ASWebAuthenticationSession?

  func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
    let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
    if let key = scenes.flatMap(\.windows).first(where: \.isKeyWindow) {
      return key
    }
    return scenes.first?.windows.first ?? ASPresentationAnchor()
  }

  static func authenticate(url: URL, callbackScheme: String) async throws -> URL {
    let holder = BrowserPasskeySession()
    return try await withTaskCancellationHandler {
      try await withCheckedThrowingContinuation { continuation in
        let session = ASWebAuthenticationSession(
          url: url,
          callbackURLScheme: callbackScheme
        ) { callbackURL, error in
          holder.session = nil
          if let callbackURL {
            continuation.resume(returning: callbackURL)
          } else if let authError = error as? ASWebAuthenticationSessionError,
            authError.code == .canceledLogin
          {
            continuation.resume(throwing: BrowserPasskeyError.cancelled)
          } else {
            continuation.resume(throwing: error ?? BrowserPasskeyError.invalidCallback)
          }
        }
        session.presentationContextProvider = holder
        session.prefersEphemeralWebBrowserSession = true
        holder.session = session
        if !session.start() {
          holder.session = nil
          continuation.resume(throwing: BrowserPasskeyError.presentationUnavailable)
        }
      }
    } onCancel: {
      Task { @MainActor in
        holder.session?.cancel()
        holder.session = nil
      }
    }
  }
}
