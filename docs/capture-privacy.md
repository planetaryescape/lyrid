# Marginalia Capture privacy policy

Bhekani Khumalo maintains Marginalia Capture. Contact marginalia@bhekani.com with privacy questions.

When you connect, the extension uses your existing sign-in on the reader you choose. It stores that reader’s address and an access token in this Chrome profile. The extension does not receive your password.

When you save a page, the extension sends its address to your reader to check for an existing copy. To update the toolbar tick, it can also check addresses Chrome makes available when you activate a tab or a page loads. This includes pages on your reader’s site and pages where Chrome still grants access after a click. Addresses can include query parameters. The extension does not request your Chrome history.

For a new save, the extension extracts the article from the open page. It sends the article HTML, title, address and available author name to your reader. These can include private material from pages where you have signed in. When you highlight a selected passage, the extension sends the selected text and up to 160 characters of surrounding text before and after it so your reader can anchor the mark to the right paragraph. When you save an open PDF tab, the extension reads the PDF bytes using your browser session and uploads them to the file upload address returned by your reader. When you choose **Save link to Marginalia**, the extension sends the link address to your reader so your reader can fetch it. The confirmation card can show the article title, a quote you just highlighted and counts of notes and marks. It does not display note text.

Pending articles stay in local extension storage until sent or removed. After a successful save, the extension replaces the article text with a receipt. It keeps the title, save and article IDs, reader link, whether the article was new and a fingerprint of the reader address and token. Pending articles and receipts share a limit of 20 entries and 6 MB. Neither expires when you disconnect or over time. Chrome does not sync this storage. Anyone with access to your browser profile may be able to read it.

Choose **Remove** in the extension options to clear a pending article or receipt from this browser. This leaves saved articles in your library. To revoke access, open **Sources → Sending from other apps** in your reader. Select **Revoke** beside **Chrome extension**. Uninstalling clears the extension’s local data.

The extension sends data only to your chosen reader. It does not sell your data or use it for advertising. The [hosted reader’s privacy policy](https://reader.bhekani.com/privacy) explains hosting, service providers, automatic processing, retention and account deletion. If you connect another reader, check its operator’s policy.

Marginalia Capture’s use and transfer of information from Chrome APIs follows the [Chrome Web Store User Data Policy](https://developer.chrome.com/docs/webstore/program-policies/limited-use), including its Limited Use requirements.
