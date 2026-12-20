import Foundation

struct PassageSpan: Equatable {
  let start: Int
  let from: Int
  let end: Int
  let to: Int

  init(_ a: Int, _ first: NSRange, through b: Int, _ last: NSRange) {
    if a == b {
      start = a
      end = a
      from = min(first.location, last.location)
      to = max(NSMaxRange(first), NSMaxRange(last))
    } else {
      let (head, tail) = a < b ? (first, last) : (last, first)
      start = min(a, b)
      end = max(a, b)
      from = head.location
      to = NSMaxRange(tail)
    }
  }

  func range(in paragraph: Int, of story: Story) -> NSRange {
    let begin = paragraph == start ? from : 0
    let stop = paragraph == end ? to : story.paragraphs[paragraph].utf16.count
    return NSRange(location: begin, length: max(0, stop - begin))
  }

  func pieces(of story: Story) -> [PassageInk.Piece] {
    (start...end).map { index in
      let range = range(in: index, of: story)
      return PassageInk.Piece(paragraph: index, offset: range.location, length: range.length)
    }
  }
}

extension Story {
  func words(in span: PassageSpan) -> String {
    (span.start...span.end).map { index in
      (paragraphs[index] as NSString).substring(with: span.range(in: index, of: self))
    }.joined(separator: "\n")
  }

  func span(of quote: String, near hint: Int?) -> PassageSpan? {
    let target = quote.utf16.filter { !$0.isSpace }
    let short = target.count < 12
    guard !target.isEmpty, !short || (hint != nil && quote.contains(where: \.isWhitespace))
    else { return nil }
    var letters = [UInt16]()
    var places = [(paragraph: Int, offset: Int)]()
    for (index, line) in paragraphs.enumerated() {
      for (offset, unit) in line.utf16.enumerated() where !unit.isSpace {
        letters.append(unit)
        places.append((index, offset))
      }
    }
    var found: PassageSpan?
    var start = 0
    while start + target.count <= letters.count {
      if letters[start] == target[0],
        letters[start..<start + target.count].elementsEqual(target)
      {
        let first = places[start]
        let last = places[start + target.count - 1]
        let span = PassageSpan(
          first.paragraph, NSRange(location: first.offset, length: 1), through: last.paragraph,
          NSRange(location: last.offset, length: 1))
        if short {
          if first.paragraph == hint, first.paragraph != last.paragraph,
            words(in: span).split(whereSeparator: \.isWhitespace) == quote.split(whereSeparator: \.isWhitespace)
          {
            return span
          }
        } else {
          if hint == nil || first.paragraph == hint { return span }
          if found == nil { found = span }
        }
      }
      start += 1
    }
    return found
  }
}

extension UInt16 {
  fileprivate var isSpace: Bool { Unicode.Scalar(self)?.properties.isWhitespace == true }
}
