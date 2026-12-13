enum DeskService {
  struct Item: Decodable {
    let _id: String
    let title: String
    let url: String
    let author: String?
    let content: String?
    var contentHtml: String? = nil
  }
}
