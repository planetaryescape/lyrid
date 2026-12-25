import AuthenticationServices
import CryptoKit
import Foundation
import UIKit

enum BrowserPasskeyError: Error, Equatable {
  case cancelled
  case unsupportedServer
  case disabledByServer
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
    var generator = SystemRandomNumberGenerator()
    let bytes = (0..<byteCount).map { _ in UInt8.random(in: .min ... .max, using: &generator) }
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
  private var continuation: CheckedContinuation<URL, Error>?
  private var pendingResult: Result<URL, Error>?
  private var settled = false

  func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
    let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
    if let key = scenes.flatMap(\.windows).first(where: \.isKeyWindow) {
      return key
    }
    return scenes.first?.windows.first ?? ASPresentationAnchor()
  }

  nonisolated static func mapError(_ error: Error?) -> Error {
    if let authError = error as? ASWebAuthenticationSessionError {
      switch authError.code {
      case .canceledLogin:
        return BrowserPasskeyError.cancelled
      case .presentationContextNotProvided, .presentationContextInvalid:
        return BrowserPasskeyError.presentationUnavailable
      @unknown default:
        return authError
      }
    }
    return error ?? BrowserPasskeyError.invalidCallback
  }

  func attach(_ continuation: CheckedContinuation<URL, Error>) -> Bool {
    if let result = pendingResult {
      pendingResult = nil
      continuation.resume(with: result)
      return false
    }
    self.continuation = continuation
    return true
  }

  func finish(_ result: Result<URL, Error>) {
    session = nil
    guard !settled else { return }
    settled = true
    if let pending = continuation {
      continuation = nil
      pending.resume(with: result)
    } else {
      pendingResult = result
    }
  }

  static func authenticate(url: URL, callbackScheme: String) async throws -> URL {
    let holder = BrowserPasskeySession()
    return try await withTaskCancellationHandler {
      try await withCheckedThrowingContinuation { continuation in
        guard holder.attach(continuation) else { return }
        let session = ASWebAuthenticationSession(
          url: url,
          callbackURLScheme: callbackScheme
        ) { callbackURL, error in
          Task { @MainActor in
            if let callbackURL {
              holder.finish(.success(callbackURL))
            } else {
              holder.finish(.failure(Self.mapError(error)))
            }
          }
        }
        session.presentationContextProvider = holder
        session.prefersEphemeralWebBrowserSession = true
        holder.session = session
        if !session.start() {
          holder.finish(.failure(BrowserPasskeyError.presentationUnavailable))
        }
      }
    } onCancel: {
      Task { @MainActor in
        holder.session?.cancel()
        holder.finish(.failure(CancellationError()))
      }
    }
  }
}
