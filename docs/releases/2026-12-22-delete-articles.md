# Readers can delete an article

Open the article and choose **More actions → Delete article…**. A book shows **Delete book…**. The dialog counts what goes with it and starts on **Keep**. On iPhone and iPad, the control is at the end of **Article options**, from version 1.3 (build 33).

| Goes | Stays |
| --- | --- |
| The article or book and its pictures | Reading time and reading statistics |
| Highlights, notes, saved answers and kept margin notes | Words the reader looked up |
| Rating, comments and reflections | The copy in Readwise Reader and its highlights |
| Saved and loved state, tag links and idea map links | Scripture references the reader kept |
| | Text and margin notes that another reader shares |

Feed checks and Readwise sync skip a deleted article. The reader can add it again with its link or file. See [the decisions](../decisions.md).

## Deploy and roll back

Deploy the backend before the website. The schema change makes `articleImportKeys.articleId` optional. After the first deletion, the earlier schema no longer matches the data, so do not roll the backend back to a version before this one. To roll back the website, promote the earlier deployment and leave the backend as it is. The app from version 1.3 needs `articles:deletionPreview` and `articles:remove` in the website’s list of allowed functions. A website deployment without them still works, but the app cannot delete until a deployment with them is live again.

## What was checked

- The whole flow ran in a browser against an isolated local backend with test data. The dialog counted the marks, and Escape and **Keep** cancelled. Without a connection, the reader refused. After a deletion, the article, its marks and its rating were gone, a second article was untouched, and a feed that offered the same link again added nothing.
- Backend tests cover ownership, books, Readwise sync, a feed removal in progress, and import again after a deletion.
- On the live site, the pages, headers and session route answer as expected. The deployed script has the control, and a signed-out request for the deletion preview is refused.
- No article was deleted on the live site, so the signed-in flow there is not checked.

## The iPhone and iPad app

The app calls the backend through a list of allowed functions on the website. Deploy the website with `articles:deletionPreview` and `articles:remove` in that list before you release the app. The app removes every copy of the article from the device, including a copy that the reader saved by hand. See [the issue](../issues/ios-delete-article.md).

Checks for version 1.3 (build 33):

- 668 unit tests ran on an iPhone simulator, with 17 skipped and no failures. They cover copies saved by hand, books, second copies, another account on the same device, a deletion that fails, and a device that cannot save.
- Interface tests delete an article after the question, and refuse without a connection. They use recorded replies, not the live account.
- On 22 December 2026, Apple accepted build 33 for review. Nobody has deleted an article with the app on a real phone yet.
