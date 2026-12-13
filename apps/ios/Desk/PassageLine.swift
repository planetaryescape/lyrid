import SwiftUI

struct PassageLine: View {
  let story: Story
  let index: Int
  let size: CGFloat
  let opening: Bool
  let verse: EditionVerse?
  let speaking: Bool
  var remarks = [Annotation]()
  let openMargin: () -> Void
  let mark: (NSRange, String, String) -> Void
  let define: (NSRange) -> Void
  let ask: (NSRange) -> Void
  let visit: (URL) -> Void
  @State private var type = ReadingType.shared
  @State private var look = DeskLook.shared

  private var layout: LineLook { story.looks?[index] ?? LineLook() }

  private var wash: UIColor? {
    if story.marks.contains(index) { return PassageInk.tint("yellow").withAlphaComponent(0.28) }
    return speaking ? UIColor(DeskColor.lit) : nil
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 14) {
      ForEach(layout.before) { PassagePicture(picture: $0) }
      if let verse {
        edition(verse)
      } else {
        framed
      }
      ForEach(layout.after) { PassagePicture(picture: $0) }
    }
  }

  @ViewBuilder private var framed: some View {
    switch layout.block {
    case .item(let marker, let depth):
      HStack(alignment: .firstTextBaseline, spacing: 10) {
        Text(marker).font(Font(type.choice.face.font(size))).monospacedDigit()
          .foregroundStyle(DeskColor.muted).frame(minWidth: size, alignment: .trailing)
          .accessibilityHidden(marker == "•")
        text
      }.padding(.leading, CGFloat(min(depth, 4)) * size)
    case .quote:
      text.padding(.leading, 16).overlay(alignment: .leading) {
        Rectangle().fill(DeskColor.rule).frame(width: 2)
      }
    case .code:
      ScrollView(.horizontal) {
        Text(story.paragraphs[index]).font(.system(size: size * 0.8, design: .monospaced))
          .foregroundStyle(DeskColor.ink).textSelection(.enabled).padding(14)
      }
      .scrollIndicators(.hidden).background(DeskColor.chip, in: .rect(cornerRadius: 8))
    case .heading:
      text.padding(.top, size * 0.6).accessibilityAddTraits(.isHeader)
    default: text
    }
  }

  private var text: some View {
    PassageText(
      line: story.paragraphs[index], look: layout, choice: type.choice, size: size,
      opening: opening, theme: look.theme, marks: story.strokes(index), remarks: remarks,
      wash: wash,
      openMargin: openMargin, mark: mark, define: define, ask: ask, visit: visit)
      .fixedSize(horizontal: false, vertical: true)
  }

  private func edition(_ verse: EditionVerse) -> some View {
    VStack(alignment: .leading, spacing: 8) {
      if let heading = verse.heading {
        Text(heading).font(Font(type.choice.face.font(size * 1.1, bold: true)))
          .foregroundStyle(DeskColor.ink).padding(.top, 10).accessibilityAddTraits(.isHeader)
      }
      HStack(alignment: .firstTextBaseline, spacing: 10) {
        Text(verse.label).font(.caption.monospacedDigit()).foregroundStyle(DeskColor.muted)
        Text(verse.text).font(Font(type.choice.face.font(size)))
          .lineSpacing(size * type.choice.spacing).foregroundStyle(DeskColor.ink)
          .background(wash.map { Color(uiColor: $0) } ?? .clear)
          .underline(story.strokes(index).contains { $0.kind != "highlight" })
          .textSelection(.enabled)
      }
      ForEach(verse.notes, id: \.self) { note in
        Text(note).font(.caption).foregroundStyle(DeskColor.muted)
      }
    }
  }
}

extension EditionVerse {
  var label: String {
    let numbers = places.compactMap { $0.split(separator: ".").last }
    guard let first = numbers.first, let last = numbers.last, first != last else {
      return numbers.first.map(String.init) ?? ""
    }
    return "\(first)–\(last)"
  }
}

struct TableRow: View {
  let story: Story
  let cells: [Int]
  let size: CGFloat
  let open: (Int) -> Void
  @State private var type = ReadingType.shared

  private var header: Bool {
    cells.allSatisfy {
      if case .cell(_, _, let header) = story.looks?[$0]?.block { header } else { false }
    }
  }

  var body: some View {
    HStack(alignment: .top, spacing: 12) {
      ForEach(cells, id: \.self) { index in
        Button {
          open(index)
        } label: {
          Text(story.paragraphs[index])
            .font(Font(type.choice.face.font(size * 0.86, bold: header)))
            .foregroundStyle(DeskColor.ink).multilineTextAlignment(.leading)
            .background(story.markedParagraphs.contains(index) ? DeskColor.lit : .clear)
            .frame(maxWidth: .infinity, alignment: .leading)
        }.buttonStyle(.plain)
      }
    }
    .padding(.bottom, 10)
    .overlay(alignment: .bottom) { Rectangle().fill(DeskColor.rule).frame(height: header ? 2 : 1) }
    .accessibilityElement(children: .contain)
  }
}

struct PassagePicture: View {
  let picture: LineLook.Picture
  @State private var image: UIImage?
  @State private var failed = false
  @State private var enlarged = false

  var body: some View {
    Group {
      if let image {
        Button {
          enlarged = true
        } label: {
          Image(uiImage: image).resizable().scaledToFit()
            .frame(maxWidth: min(image.size.width, 1200)).clipShape(.rect(cornerRadius: 6))
        }.buttonStyle(.plain)
      } else if failed {
        Button(picture.words.isEmpty ? "Picture unavailable. Try again" : picture.words) {
          failed = false
        }.buttonStyle(DeskLink())
      } else {
        RoundedRectangle(cornerRadius: 6).fill(DeskColor.chip).frame(height: 180)
          .overlay { ProgressView() }
          .task {
            image = await PictureShelf.shared.picture(picture.url)
            failed = image == nil && !Task.isCancelled
          }
      }
    }
    .accessibilityLabel(picture.words.isEmpty ? "Picture" : picture.words)
    .fullScreenCover(isPresented: $enlarged) {
      if let image { EnlargedPicture(image: image, words: picture.words) }
    }
  }
}

private struct EnlargedPicture: View {
  let image: UIImage
  let words: String
  @Environment(\.dismiss) private var dismiss
  @State private var zoom = 1.0
  @GestureState private var pinch = 1.0

  var body: some View {
    NavigationStack {
      GeometryReader { space in
        ScrollView([.horizontal, .vertical]) {
          Image(uiImage: image).resizable().scaledToFit()
            .frame(width: space.size.width * max(1, zoom * pinch))
            .frame(minWidth: space.size.width, minHeight: space.size.height)
            .accessibilityLabel(words.isEmpty ? "Picture" : words)
        }
      }
      .gesture(
        MagnifyGesture().updating($pinch) { value, state, _ in state = value.magnification }
          .onEnded { zoom = min(5, max(1, zoom * $0.magnification)) }
      )
      .onTapGesture(count: 2) { withAnimation { zoom = zoom > 1 ? 1 : 2.5 } }
      .background(DeskColor.page)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() } }
        ToolbarItem(placement: .primaryAction) {
          ShareLink(
            item: Image(uiImage: image),
            preview: SharePreview(words.isEmpty ? "Picture" : words, image: Image(uiImage: image)))
        }
      }
    }
  }
}

actor PictureShelf {
  static let shared = PictureShelf()
  private static let limit = 12_000_000
  private let session: URLSession

  init(cache: URLCache = URLCache(memoryCapacity: 24_000_000, diskCapacity: 300_000_000)) {
    let settings = URLSessionConfiguration.default
    settings.urlCache = cache
    settings.requestCachePolicy = .returnCacheDataElseLoad
    session = URLSession(configuration: settings)
  }

  func picture(_ url: URL) async -> UIImage? {
    guard let (data, response) = try? await session.data(from: url), data.count <= Self.limit,
      (response as? HTTPURLResponse)?.statusCode == 200
    else { return nil }
    return await UIImage(data: data)?.byPreparingThumbnail(ofSize: Self.fit(data))
  }

  func keep(_ story: Story) async {
    for look in (story.looks ?? [:]).values {
      for picture in look.before + look.after {
        guard !Task.isCancelled else { return }
        _ = try? await session.data(from: picture.url)
      }
    }
  }

  private static func fit(_ data: Data) -> CGSize {
    guard let size = UIImage(data: data)?.size, size.width > 0 else { return .zero }
    let scale = min(1, 1600 / max(size.width, size.height))
    return CGSize(width: size.width * scale, height: size.height * scale)
  }
}
