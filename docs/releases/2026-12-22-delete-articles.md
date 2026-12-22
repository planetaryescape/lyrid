# Readers can delete an article from the website

Open the article and choose **More actions → Delete article…**. A book shows **Delete book…**. The dialog counts what goes with it and starts on **Keep**.

| Goes | Stays |
| --- | --- |
| The article or book and its pictures | Reading time and reading statistics |
| Highlights, notes, saved answers and kept margin notes | Words the reader looked up |
| Rating, comments and reflections | The copy in Readwise Reader and its highlights |
| Saved and loved state, tag links and idea map links | Scripture references the reader kept |
| | Text and margin notes that another reader shares |

Feed checks and Readwise sync skip a deleted article. The reader can add it again with its link or file. See [the decisions](../decisions.md).

## Deploy and roll back

Deploy the backend before the website. The schema change makes `articleImportKeys.articleId` optional. After the first deletion, the earlier schema no longer matches the data, so do not roll the backend back to a version before this one. To roll back the website, promote the earlier deployment and leave the backend as it is.

## What was checked

- The whole flow ran in a browser against an isolated local backend with test data. The dialog counted the marks, and Escape and **Keep** cancelled. Without a connection, the reader refused. After a deletion, the article, its marks and its rating were gone, a second article was untouched, and a feed that offered the same link again added nothing.
- Backend tests cover ownership, books, Readwise sync, a feed removal in progress, and import again after a deletion.
- On the live site, the pages, headers and session route answer as expected. The deployed script has the control, and a signed-out request for the deletion preview is refused.
- No article was deleted on the live site, so the signed-in flow there is not checked.

## Not included

The iPhone and iPad app does not have the control yet. See [the issue](../issues/ios-delete-article.md).
