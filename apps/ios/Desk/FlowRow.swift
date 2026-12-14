import SwiftUI

struct FlowRow: Layout {
  var spacing: CGFloat = 8

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    place(subviews, in: proposal.width ?? .infinity).size
  }

  func placeSubviews(
    in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()
  ) {
    for (index, spot) in place(subviews, in: bounds.width).spots.enumerated() {
      subviews[index].place(
        at: CGPoint(x: bounds.minX + spot.minX, y: bounds.minY + spot.minY),
        proposal: ProposedViewSize(width: spot.width, height: spot.height))
    }
  }

  private func place(_ subviews: Subviews, in width: CGFloat) -> (size: CGSize, spots: [CGRect]) {
    var spots = [CGRect]()
    var x: CGFloat = 0
    var y: CGFloat = 0
    var row: CGFloat = 0
    var widest: CGFloat = 0
    for view in subviews {
      var size = view.sizeThatFits(.unspecified)
      if size.width > width {
        size = view.sizeThatFits(ProposedViewSize(width: width, height: nil))
      }
      if x > 0, x + size.width > width {
        x = 0
        y += row + spacing
        row = 0
      }
      spots.append(CGRect(origin: CGPoint(x: x, y: y), size: size))
      x += size.width + spacing
      row = max(row, size.height)
      widest = max(widest, x - spacing)
    }
    return (CGSize(width: widest, height: y + row), spots)
  }
}
