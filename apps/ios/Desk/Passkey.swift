import AuthenticationServices
import Foundation

struct PasskeyOffer: Decodable {
  struct Key: Decodable { let id: String }
  struct Party: Decodable { let id: String? }
  struct Person: Decodable {
    let id: String
    let name: String
  }

  let challenge: String
  let rpId: String?
  let rp: Party?
  let user: Person?
  let allowCredentials: [Key]?
  let excludeCredentials: [Key]?

  private func provider() -> ASAuthorizationPlatformPublicKeyCredentialProvider {
    ASAuthorizationPlatformPublicKeyCredentialProvider(
      relyingPartyIdentifier: rpId ?? rp?.id ?? AccountReader.root.host() ?? "")
  }

  func signIn() throws -> ASAuthorizationRequest {
    guard let challenge = Data(passkey: challenge) else { throw ReaderError.unreachable }
    let request = provider().createCredentialAssertionRequest(challenge: challenge)
    request.allowedCredentials = Self.keys(allowCredentials)
    request.userVerificationPreference = .required
    return request
  }

  func enrol() throws -> ASAuthorizationRequest {
    guard let challenge = Data(passkey: challenge), let user, let id = Data(passkey: user.id)
    else { throw ReaderError.unreachable }
    let request = provider().createCredentialRegistrationRequest(
      challenge: challenge, name: user.name, userID: id)
    request.excludedCredentials = Self.keys(excludeCredentials)
    request.userVerificationPreference = .required
    return request
  }

  private static func keys(_ keys: [Key]?)
    -> [ASAuthorizationPlatformPublicKeyCredentialDescriptor]
  {
    (keys ?? []).compactMap { Data(passkey: $0.id) }
      .map(ASAuthorizationPlatformPublicKeyCredentialDescriptor.init(credentialID:))
  }

  static func answer(_ assertion: ASAuthorizationPlatformPublicKeyCredentialAssertion)
    -> [String: Any]
  {
    answer(
      assertion.credentialID,
      [
        "clientDataJSON": assertion.rawClientDataJSON.passkeyText,
        "authenticatorData": assertion.rawAuthenticatorData.passkeyText,
        "signature": assertion.signature.passkeyText,
        "userHandle": assertion.userID.passkeyText,
      ])
  }

  static func answer(_ registration: ASAuthorizationPlatformPublicKeyCredentialRegistration)
    throws -> [String: Any]
  {
    guard let attestation = registration.rawAttestationObject else {
      throw ReaderError.unreachable
    }
    return answer(
      registration.credentialID,
      [
        "clientDataJSON": registration.rawClientDataJSON.passkeyText,
        "attestationObject": attestation.passkeyText,
        "transports": ["internal", "hybrid"],
      ])
  }

  private static func answer(_ id: Data, _ response: [String: Any]) -> [String: Any] {
    let id = id.passkeyText
    return [
      "id": id, "rawId": id, "type": "public-key", "authenticatorAttachment": "platform",
      "clientExtensionResults": [String: Any](), "response": response,
    ]
  }
}

extension Data {
  init?(passkey text: String) {
    var value = text.replacingOccurrences(of: "-", with: "+").replacingOccurrences(
      of: "_", with: "/")
    value += String(repeating: "=", count: (4 - value.count % 4) % 4)
    self.init(base64Encoded: value)
  }

  var passkeyText: String {
    base64EncodedString().replacingOccurrences(of: "+", with: "-")
      .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
  }
}
