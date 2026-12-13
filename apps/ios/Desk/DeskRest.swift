import Foundation

enum DeskRest: Equatable, Sendable {
  case quiet, preparing, arriving, empty, finished

  var waits: Bool { self == .preparing || self == .arriving }

  private struct Counts: Decodable {
    let annotatedTotal: Double?
    let waiting: Double?
  }
  private struct Row: Decodable {}
  private struct Readwise: Decodable { let connected: Bool }

  @MainActor static func read(from source: any DeskSource) async -> DeskRest {
    guard let counts: Counts = try? await source.query("home:counts", [:]) else { return .quiet }
    guard counts.annotatedTotal == 0 else { return counts.waiting == 0 ? .finished : .quiet }
    async let feeds: [Row]? = try? source.query("feeds:list", [:])
    async let readwise: Readwise? = try? source.query("readwise:status", [:])
    let (list, sync) = await (feeds, readwise)
    if list?.isEmpty == false || sync?.connected == true { return .arriving }
    return list == nil || sync == nil ? .quiet : .empty
  }
}
