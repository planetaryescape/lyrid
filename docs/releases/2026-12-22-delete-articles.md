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

## Not included

The iPhone and iPad app does not have the control yet. See [the issue](../issues/ios-delete-article.md).
