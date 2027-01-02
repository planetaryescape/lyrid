import AuthenticationServices
import CryptoKit
import Foundation
import React
import Security
import UIKit

@objc(LyridPasskeySession)
public final class LyridPasskeySession: NSObject, RCTBridgeModule {
  public static func moduleName() -> String! { "LyridPasskeySession" }

  @objc public static func requiresMainQueueSetup() -> Bool { false }

  @objc public var methodQueue: DispatchQueue { .main }

  private final class AnchorProvider: NSObject,
    ASWebAuthenticationPresentationContextProviding
  {
    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
      let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
      if let key = scenes.flatMap(\.windows).first(where: \.isKeyWindow) {
        return key
      }
      return scenes.first?.windows.first ?? ASPresentationAnchor()
    }
  }

  private struct Pending {
    let state: String
    let verifier: String
    let session: ASWebAuthenticationSession
    let anchor: AnchorProvider
    let resolve: RCTPromiseResolveBlock
    let reject: RCTPromiseRejectBlock
  }

  private var pending: [String: Pending] = [:]

  private static func token() -> String {
    var bytes = [UInt8](repeating: 0, count: 32)
    _ = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
    return Data(bytes).base64EncodedString()
      .replacingOccurrences(of: "+", with: "-")
      .replacingOccurrences(of: "/", with: "_")
      .replacingOccurrences(of: "=", with: "")
  }

  private static func challenge(for verifier: String) -> String {
    let digest = SHA256.hash(data: Data(verifier.utf8))
    return Data(digest).base64EncodedString()
      .replacingOccurrences(of: "+", with: "-")
      .replacingOccurrences(of: "/", with: "_")
      .replacingOccurrences(of: "=", with: "")
  }

  private static func callbackCode(
    _ callbackURL: URL?, state: String
  ) -> String? {
    guard let callbackURL,
      let parts = URLComponents(url: callbackURL, resolvingAgainstBaseURL: false),
      parts.scheme?.lowercased() == "lyrid",
      parts.host?.lowercased() == "auth-callback",
      let items = parts.queryItems,
      items.first(where: { $0.name == "state" })?.value == state,
      let code = items.first(where: { $0.name == "code" })?.value,
      (32...128).contains(code.count)
    else { return nil }
    let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-_"))
    return code.unicodeScalars.allSatisfy(allowed.contains) ? code : nil
  }

  @objc(authenticate:serverOrigin:resolve:reject:)
  public func authenticate(
    _ requestId: String,
    serverOrigin: String,
    resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    guard pending[requestId] == nil,
      let parts = URLComponents(string: serverOrigin),
      parts.scheme?.lowercased() == "https",
      let host = parts.host, !host.isEmpty,
      parts.user == nil, parts.password == nil,
      parts.query == nil, parts.fragment == nil,
      parts.path.isEmpty || parts.path == "/",
      let root = URL(string: serverOrigin)
    else {
      reject("unavailable", "Passkey sign-in is unavailable for this server.", nil)
      return
    }
    let state = Self.token()
    let verifier = Self.token()
    guard
      var components = URLComponents(
        url: root.appendingPathComponent("ios/sign-in"),
        resolvingAgainstBaseURL: false)
    else {
      reject("unavailable", "Passkey sign-in is unavailable for this server.", nil)
      return
    }
    components.queryItems = [
      URLQueryItem(name: "state", value: state),
      URLQueryItem(name: "challenge", value: Self.challenge(for: verifier)),
    ]
    guard let url = components.url else {
      reject("unavailable", "Passkey sign-in is unavailable for this server.", nil)
      return
    }
    let anchor = AnchorProvider()
    let session = ASWebAuthenticationSession(
      url: url, callbackURLScheme: "lyrid"
    ) { [weak self] callbackURL, error in
      DispatchQueue.main.async {
        self?.complete(requestId, callbackURL: callbackURL, error: error)
      }
    }
    session.presentationContextProvider = anchor
    session.prefersEphemeralWebBrowserSession = true
    pending[requestId] = Pending(
      state: state, verifier: verifier, session: session, anchor: anchor,
      resolve: resolve, reject: reject)
    if !session.start() {
      pending.removeValue(forKey: requestId)
      reject("unavailable", "Passkey sign-in could not open.", nil)
    }
  }

  @objc(cancelRequest:resolve:reject:)
  public func cancelRequest(
    _ requestId: String,
    resolve: @escaping RCTPromiseResolveBlock,
    reject: @escaping RCTPromiseRejectBlock
  ) {
    guard let entry = pending.removeValue(forKey: requestId) else {
      resolve(nil)
      return
    }
    entry.reject("cancelled", "Passkey sign-in was cancelled.", nil)
    entry.session.cancel()
    resolve(nil)
  }

  private func complete(
    _ requestId: String,
    callbackURL: URL?,
    error: Error?
  ) {
    guard let entry = pending.removeValue(forKey: requestId) else { return }
    if let error {
      if let authError = error as? ASWebAuthenticationSessionError,
        authError.code == .canceledLogin
      {
        entry.reject("cancelled", "Passkey sign-in was cancelled.", nil)
        return
      }
      entry.reject("failed", "Passkey sign-in did not finish.", nil)
      return
    }
    guard let code = Self.callbackCode(callbackURL, state: entry.state) else {
      entry.reject("invalid", "Passkey sign-in returned an invalid result.", nil)
      return
    }
    entry.resolve(["code": code, "verifier": entry.verifier])
  }
}
