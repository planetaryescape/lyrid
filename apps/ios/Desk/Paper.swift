import SwiftUI

extension View {
  func onPaper() -> some View {
    scrollContentBackground(.hidden).background(DeskColor.page.ignoresSafeArea())
  }
}
