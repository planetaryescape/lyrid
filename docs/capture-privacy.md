# Lyrid extension privacy policy

Bhekani Khumalo maintains the Lyrid extension for Chromium. Send privacy questions to lyrid@bhekani.com.

## Your reader checks addresses and receives saves

You choose the hosted reader or your own Lyrid server. Connecting uses your sign-in on that reader. The extension receives an access token and stores it with the reader address in this Chrome profile. Your password stays with the reader.

When you save, open or switch tabs, the extension can send addresses Chrome makes available to your reader to check for a saved copy and update the toolbar tick. This includes pages on the reader’s site and pages where Chrome still grants access after a click. Addresses can include private details in query parameters. The extension does not request your browsing history.

When you save a new article, the extension reads the open page and sends the article HTML, title, address and available author name to your reader. That can include private text you signed in to read. Saving an open PDF uploads the file using the upload address your reader supplies. The extension uses your browser session to read the PDF. **Save link to Lyrid** sends the link address so your reader can fetch the page.

## Reading tools use the saved article and your selections

When you activate a saved article, the extension reads the page text to find your marks and notes. It can do this again after the page changes or reloads in the same tab. Your reader sends the extension the article’s summary, passages, marks, notes, margin notes and kept answers. Selecting words alone leaves your library unchanged.

- A highlight or note sends your reader the passage and up to 160 characters on either side to locate it. Saving a note also sends the words you wrote. Edits, colour changes and deletions go to the same reader.
- Definitions, explanations, simpler wording and questions about a passage can send the passage, nearby words and the surrounding sentence to your reader. The sentence field holds up to 2,000 characters. Questions and follow-ups can include earlier turns in the conversation. Your reader can use the saved article and its service providers to answer.
- Keeping an answer sends your reader the answer or its identifier and any related passage, question and conversation. Copying a passage link puts the selected words in a URL on your clipboard. Anyone you share the link with can read those words.

## What the publisher can see

The publisher can see the page, your selection and which words you mark. It may detect the controls, where notes appear and how you interact with them. The confirmation card can show an article title, counts and a highlighted quote.

Your notes, questions, answers and summary appear in separate extension frames. The publisher’s scripts cannot read their contents or the reader token through the page. The extension checks the tab, document, article and a short-lived key before giving a frame access.

## What stays in Chrome

The extension uses local storage for the reader connection, the last highlight colour, the edge tab’s position, pending articles and receipts. After a successful send, a receipt replaces the article text. It includes the title, save and article IDs, reader link, whether the article was new and a fingerprint of the reader address and token.

Pending articles and receipts share a limit of 20 entries and 6 MB. They stay until you send or remove them, even after disconnecting. Chrome’s extension session storage can hold active page addresses, titles, reader links, article IDs, connection identifiers, access requests, drafts and conversations. Save notes and keep answers you want to retain before closing the browser. Chrome does not sync this extension storage. Anyone with access to your browser profile or extension debugging may be able to read it.

## Remove data or disconnect

In **Browser saves**, choose **Cancel send** for a waiting article or **Clear** for a receipt. Switching readers hides earlier titles and links. Pending articles stay with their original connection. If you restore reading access, the extension checks that a replacement token can read the same saved article before updating that connection and asking the reader to revoke the old token.

**Disconnect this browser** removes the local token and asks your reader to revoke it. If the reader was unreachable, open **Sources → Sending from other apps** and choose **Revoke** beside **Chrome extension**. Uninstalling clears local extension data. To delete a saved article or note from your library, remove it in Lyrid.

The extension does not sell your data or use it for advertising. The [hosted reader’s privacy policy](https://reader.bhekani.com/privacy) explains hosting, service providers, automatic processing, retention and account deletion. If you connect another reader, check its operator’s policy.

Lyrid’s use and transfer of information from Chrome APIs follows the [Chrome Web Store User Data Policy](https://developer.chrome.com/docs/webstore/program-policies/limited-use), including its Limited Use requirements.
