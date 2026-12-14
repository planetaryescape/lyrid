import XCTest

@testable import Marginalia

final class RichTextTests: XCTestCase {
  private func read(_ html: String) throws -> Story {
    try Story.extract(
      "<article>\(html)</article>", url: XCTUnwrap(URL(string: "https://example.com/a/b")))
  }

  func testStylesCoverTheExactWordsAfterSpacesCollapse() throws {
    let story = try read("<p>Boil  the\n <b>clear 👋 water</b> and <em>wait</em>.</p>")
    XCTAssertEqual(story.paragraphs, ["Boil the clear 👋 water and wait."])
    let spans = try XCTUnwrap(story.looks?[0]?.spans)
    let words = spans.map { (story.paragraphs[0] as NSString).substring(with: $0.range) }
    XCTAssertEqual(words, ["clear 👋 water", "wait"])
    XCTAssertTrue(spans[0].style.bold)
    XCTAssertTrue(spans[1].style.italic)
  }

  func testHeadingsListsQuotesCodeAndCaptionsKeepTheirShape() throws {
    let story = try read(
      """
      <h2>Part</h2><ol start="3"><li>Three<ul><li>Inner</li></ul></li><li>Four</li></ol>
      <blockquote><p>Said.</p></blockquote><pre>if x {
        y
      }</pre><figure><img src="/p.png" alt="A pot"><figcaption>Pot</figcaption></figure><p>End</p>
      """)
    XCTAssertEqual(
      story.paragraphs, ["Part", "Three", "Inner", "Four", "Said.", "if x {\n  y\n}", "Pot", "End"])
    let blocks = story.paragraphs.indices.map { story.looks?[$0]?.block ?? .body }
    XCTAssertEqual(
      blocks,
      [
        .heading(2), .item(marker: "3.", depth: 0), .item(marker: "•", depth: 1),
        .item(marker: "4.", depth: 0), .quote, .code, .caption, .body,
      ])
    XCTAssertEqual(
      story.looks?[6]?.before,
      [LineLook.Picture(url: URL(string: "https://example.com/p.png")!, words: "A pot")])
  }

  func testLinksBecomeWholeAddressesAndUnsafeOnesAreDropped() throws {
    let story = try read(
      "<p><a href='../c'>Up</a> <a href='javascript:alert(1)'>Bad</a> <a href='#n'>Note</a></p>")
    XCTAssertEqual(
      story.looks?[0]?.spans.compactMap(\.style.link), ["https://example.com/c"])
  }

  func testTableCellsReadAsRows() throws {
    let story = try read(
      "<p>Before</p><table><tr><th>Tea</th><th>Time</th></tr><tr><td>Black</td><td>4</td></tr></table><p>After</p>"
    )
    XCTAssertEqual(
      LineLook.rows(story.looks, count: story.paragraphs.count), [[0], [1, 2], [3, 4], [5]])
  }

  func testAPictureAfterTheLastWordsIsKept() throws {
    let story = try read("<p>Words</p><img src='https://example.com/last.png'>")
    XCTAssertEqual(story.looks?[0]?.after.map(\.url.lastPathComponent), ["last.png"])
  }

  func testPlainArticlesStoreNoLooks() throws {
    let story = try read("<p>One</p><p>Two</p>")
    XCTAssertEqual(story.looks, [:])
  }
}

final class TypeTests: XCTestCase {
  func testEveryReadingTypefaceIsInTheApp() {
    XCTAssertEqual(Typeface.book.font(20).familyName, "Literata")
    XCTAssertTrue(Typeface.book.font(20, bold: true).fontName.contains("Bold"))
    XCTAssertTrue(Typeface.book.font(20, italic: true).fontName.contains("Italic"))
    XCTAssertEqual(Typeface.legible.font(20).familyName, "Atkinson Hyperlegible")
    XCTAssertEqual(DropCap.ornate.font(20, face: .serif).familyName, "Cinzel Decorative")
    XCTAssertEqual(DropCap.gothic.font(20, face: .serif).familyName, "UnifrakturMaguntia")
  }

  func testEarlierChoicesCarryOver() throws {
    let name = UUID().uuidString
    let defaults = try XCTUnwrap(UserDefaults(suiteName: name))
    defer { defaults.removePersistentDomain(forName: name) }
    defaults.set(false, forKey: "serif")
    defaults.set(1.3, forKey: "scale")
    defaults.set(true, forKey: "warm")
    let type = ReadingType(defaults)
    XCTAssertEqual(type.choice.face, .sans)
    XCTAssertEqual(type.choice.scale, 1.3)
    XCTAssertEqual(DeskLook(defaults).theme, .sepia)
    type.choice.dropCap = .gothic
    XCTAssertEqual(ReadingType(defaults).choice.dropCap, .gothic)
    type.reset()
    XCTAssertEqual(ReadingType(defaults).choice, TypeChoice())
  }

  func testEveryThemeIsReadable() {
    for palette in [
      DeskPalette.paper, .sepia, .snow, .dusk, .night, .midnight,
    ] {
      for paper in [palette.page, palette.surface] {
        for words in [palette.ink, palette.soft, palette.muted, palette.pencil] {
          XCTAssertGreaterThanOrEqual(
            contrast(words, paper), 4.5, String(format: "%06X on %06X", words, paper))
        }
      }
    }
  }

  func testWordsStayReadableOnEveryHighlight() {
    let looks: [(DeskPalette, UIUserInterfaceStyle)] = [
      (.paper, .light), (.sepia, .light), (.snow, .light), (.dusk, .dark), (.night, .dark),
      (.midnight, .dark),
    ]
    for (palette, style) in looks {
      for name in ["yellow", "green", "blue", "pink", "purple"] {
        let tint = PassageInk.tint(name).resolvedColor(
          with: UITraitCollection(userInterfaceStyle: style))
        var (red, green, blue, alpha) = (CGFloat(0), CGFloat(0), CGFloat(0), CGFloat(0))
        tint.getRed(&red, green: &green, blue: &blue, alpha: &alpha)
        let marked = zip([16, 8, 0], [red, green, blue]).reduce(UInt32(0)) { hex, part in
          let page = CGFloat(palette.page >> UInt32(part.0) & 0xFF)
          return hex | UInt32(page * (1 - alpha) + part.1 * 255 * alpha) << UInt32(part.0)
        }
        XCTAssertGreaterThanOrEqual(
          contrast(palette.ink, marked), 4.5, "\(name) on \(String(palette.page, radix: 16))")
      }
    }
  }

  private func contrast(_ a: UInt32, _ b: UInt32) -> Double {
    func light(_ hex: UInt32) -> Double {
      let parts = [16, 8, 0].map { shift -> Double in
        let value = Double(hex >> UInt32(shift) & 0xFF) / 255
        return value <= 0.03928 ? value / 12.92 : pow((value + 0.055) / 1.055, 2.4)
      }
      return 0.2126 * parts[0] + 0.7152 * parts[1] + 0.0722 * parts[2]
    }
    let (high, low) = (max(light(a), light(b)), min(light(a), light(b)))
    return (high + 0.05) / (low + 0.05)
  }
}
