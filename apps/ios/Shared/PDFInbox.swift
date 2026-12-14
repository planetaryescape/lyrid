import Foundation
import Security

struct PDFInbox: Sendable {
  struct Delivery: Codable, Sendable {
    let id: UUID
    let created: Date
    let count: Int
    var ready: Bool
  }

  private let service: String
  private let chunkSize = 3072
  init(service: String = "xyz.planetaryescape.Marginalia.pdf") {
    self.service = service
  }

  private func query(_ key: String? = nil, part: Int? = nil) -> [String: Any] {
    var result = Inbox.query
    result[kSecAttrService as String] = part == nil ? service : service + ".parts"
    if let key { result[kSecAttrAccount as String] = key + (part.map { ".\($0)" } ?? "") }
    return result
  }

  private func check(_ result: OSStatus) throws {
    guard result == errSecSuccess else {
      throw NSError(domain: NSOSStatusErrorDomain, code: Int(result))
    }
  }

  private func add(_ data: Data, key: String, part: Int? = nil) throws {
    var item = query(key, part: part)
    item[kSecValueData as String] = data
    item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
    try check(SecItemAdd(item as CFDictionary, nil))
  }

  @discardableResult func save(_ document: some Encodable) throws -> Delivery {
    let bytes = try (JSONEncoder().encode(document) as NSData).compressed(using: .zlib) as Data
    let count = (bytes.count + chunkSize - 1) / chunkSize
    guard count <= 512 else { throw PDFReadError.transfer }
    var delivery = Delivery(id: UUID(), created: Date(), count: count, ready: false)
    let key = delivery.id.uuidString
    try add(JSONEncoder().encode(delivery), key: key)
    do {
      for i in 0..<count {
        try Task.checkCancellation()
        let start = i * chunkSize
        try add(bytes.subdata(in: start..<min(start + chunkSize, bytes.count)), key: key, part: i)
      }
      delivery.ready = true
      let update = [kSecValueData as String: try JSONEncoder().encode(delivery)]
      try check(SecItemUpdate(query(key) as CFDictionary, update as CFDictionary))
      return delivery
    } catch {
      try? remove(delivery)
      throw error
    }
  }

  func pending() throws -> [Delivery] {
    var request = query()
    request[kSecReturnData as String] = true
    request[kSecMatchLimit as String] = kSecMatchLimitAll
    var items: CFTypeRef?
    let status = SecItemCopyMatching(request as CFDictionary, &items)
    if status == errSecItemNotFound { return [] }
    try check(status)
    guard let records = items as? [Data] else { throw PDFReadError.missing }
    let entries = try records.map { try JSONDecoder().decode(Delivery.self, from: $0) }
    for item in entries where !item.ready && item.created.timeIntervalSinceNow < -86_400 {
      try remove(item)
    }
    return entries.filter(\.ready).sorted { $0.created < $1.created }
  }

  private func json(_ delivery: Delivery) throws -> Data {
    guard delivery.ready, (1...512).contains(delivery.count) else { throw PDFReadError.missing }
    var data = Data()
    for i in 0..<delivery.count {
      var item = query(delivery.id.uuidString, part: i)
      item[kSecReturnData as String] = true
      var chunk: CFTypeRef?
      let status = SecItemCopyMatching(item as CFDictionary, &chunk)
      if status == errSecItemNotFound { throw PDFReadError.missing }
      try check(status)
      guard let bytes = chunk as? Data else { throw PDFReadError.missing }
      data.append(bytes)
    }
    return try (data as NSData).decompressed(using: .zlib) as Data
  }

  func page(_ delivery: Delivery) throws -> SharedPage {
    try JSONDecoder().decode(SharedPage.self, from: json(delivery))
  }

  func read(_ delivery: Delivery) throws -> PDFText {
    let pdf = try JSONDecoder().decode(PDFText.self, from: json(delivery))
    guard !pdf.paragraphs.isEmpty, pdf.pages.count == pdf.paragraphs.count else {
      throw PDFReadError.missing
    }
    return pdf
  }

  func remove(_ delivery: Delivery) throws {
    let key = delivery.id.uuidString
    func erase(_ item: [String: Any]) throws {
      let status = SecItemDelete(item as CFDictionary)
      if status != errSecItemNotFound { try check(status) }
    }
    for i in 0..<delivery.count { try erase(query(key, part: i)) }
    try erase(query(key))
  }
}
