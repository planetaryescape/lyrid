import type { Metadata } from "next";
import Link from "next/link";
import { LegalPage } from "@/components/legal-page";
import { OperatorContact } from "@/components/operator-contact";
import { SOURCE_URL } from "@/components/source-link";

export const metadata: Metadata = {
  title: "Support · Lyrid",
  description: "Get help with your library, offline reading, voice or account.",
};

export default function SupportPage() {
  return (
    <LegalPage title="Support" updatedAt={null}>
      <p>
        For help, contact <OperatorContact />. Include your device, app build or
        browser, and what happened. Leave out passwords, recovery codes, API
        keys and private reading material.
      </p>
      <h2>If you can’t sign in</h2>
      <p>
        Try your passkey or password on the <Link href="/">sign-in page</Link>.
        If you’ve lost access to the hosted library, contact support from the
        email address on your account. If someone else runs your server, ask
        them for help with your account.
      </p>
      <h2 id="host-it-yourself">Host Lyrid yourself</h2>
      <p>
        You can sign up here, or run your own copy. The code is open source at{" "}
        <a href={SOURCE_URL}>github.com/planetaryescape/lyrid</a>. The{" "}
        <a href={`${SOURCE_URL}/blob/main/docs/self-hosting.md`}>
          self-hosting guide
        </a>{" "}
        lists the accounts you need and what can cost money.
      </p>
      <h2 id="your-server">Connect to your own server</h2>
      <p>
        Use the same address on each device, such as https://read.example.org.
        Include the port if you use one. Leave off the page path. Each server
        keeps its own accounts, books and notes.
      </p>
      <ul>
        <li>
          On the web, choose <strong>Use another server</strong> at sign-in.
          Check the address, sign in there and bookmark the page.
        </li>
        <li>
          On iPhone or iPad with Lyrid 1.2 or later, choose{" "}
          <strong>Sign in → Use your own server</strong>. Enter the address,
          then sign in with your passkey or email and password.
        </li>
        <li>
          In Chrome, sign in on the web first. Open Lyrid Capture’s options,
          enter the address and choose <strong>Connect</strong>. To switch,
          finish any waiting saves and choose <strong>Change server</strong>.
        </li>
      </ul>
      <h2 id="capture">Mark a passage on the original page</h2>
      <p>
        With Lyrid Capture 0.4 or later, click the extension on an article and
        wait for it to save. Select a passage and choose{" "}
        <strong>Highlight</strong> or <strong>Add note</strong>. If you write a
        note, choose <strong>Save note</strong> and wait for “Note saved” before
        you leave. Choose <strong>Open note</strong> to see the passage in your
        library.
      </p>
      <p>
        If you reopen the article in a new tab, click the extension again. Check
        that you’re using the same server and account. The tools work in article
        text. They skip PDFs and fields you can type in.{" "}
        <Link href="/privacy#capture">See what Capture shares</Link>.
      </p>
      <h2>Before you go offline</h2>
      <p>
        Open each download in the iPhone or iPad app. In Settings, preview the
        device voice and check your on-device models. If you want Gemma 4,
        download it while you have a connection and test it with a passage. Keep
        your account signed in so you can unlock your downloads offline.
      </p>
      <p>
        On your laptop, open Settings → This device. Turn on Keep unread items
        on this device and wait for your library to sync. To ask questions
        offline, open an article and choose Reading settings → Answers → Offline
        answers. If your browser offers the 2.4 GB download, keep the tab open
        until it says Ready offline. Try a question before you leave.
      </p>
      <h2>Look up a word on iPhone or iPad</h2>
      <p>
        Select the word and choose Define. Or tap a paragraph, choose Define and
        tap the word in its sentence. English dictionary entries work offline.
        For a follow-up question, download a model, turn on Apple Intelligence
        or connect a provider. To keep questions on your device, go to Settings
        → Ask and Define and choose This device only. Definitions from account
        articles still sync.
      </p>
      <h2>Look up a word on the web</h2>
      <p>
        If no model answers, Define looks up the word in the English dictionary.
        The first lookup downloads an 8.2 MB dictionary. The word stays in your
        browser during that lookup.
      </p>
      <h2>Report an answer</h2>
      <p>
        If an answer is harmful or offensive, email the support address above.
        On iPhone or iPad, choose Report an answer in the margin or open the
        definition menu. You choose what to share. Lyrid doesn’t attach the
        passage or answer.
      </p>
      <h2>Save a page or book</h2>
      <p>
        In Safari, tap Share and choose Lyrid. The page saves as soon as the
        card opens. Choose Read now to open the article or Don’t keep this to
        undo the save. Check Downloads before going offline. If Safari shared
        only a link, Lyrid needs a connection to get the text.
      </p>
      <p>
        Tap Add and choose Open PDF or EPUB. A PDF needs selectable text. Choose
        Open on this device only to keep it off your account. An EPUB needs a
        connection and an account. Check the filename and choose Add to account
        to upload it, or Close to leave it where it is.
      </p>
      <h2>Return from a widget</h2>
      <p>
        Add Continue reading to your Home Screen or Lock Screen. Tap the title
        to return to the article. On the Home Screen, tap the headphones to hear
        it. In Control Center, Read aloud controls the current reading session.
      </p>
      <h2>If the site asks for a browser</h2>
      <p>
        On iPhone or iPad, go to Downloads and choose Open page beside the
        waiting link. Complete any check the site shows. Lyrid saves a copy on
        your device when the article appears. If the text is visible and the
        page stays open, tap Save.
      </p>
      <p>
        If you can only read it in Safari, share the open page again. You can
        also copy the article and choose Add → Add link or text → Text. Choose
        This device only to keep the copy off your account. On the web, open the
        failed link in Saved and choose Paste article text.
      </p>
      <h2>If the voice sounds robotic</h2>
      <p>
        On a laptop, open an article and choose Reading settings → Voices.
        Choose Download all four voices (71 MB). When the voices are ready,
        compare Maeve, Hugh, Zoey and Miles on the same passage. Select a name
        to keep that voice in this browser.
      </p>
      <p>
        On iPhone or iPad, open Settings → Device voice and try Maeve. All four
        English voices come with the app. For other languages, open your
        device’s Settings → Accessibility → Read &amp; Speak → Voices.
      </p>
      <h2>If speech stops</h2>
      <p>
        Switch to a device voice to keep listening offline. Account voices need
        a connection. Check the service and key you chose in{" "}
        <Link href="/account/services#voice-providers">
          Settings → AI and voices
        </Link>
        .
      </p>
      <h2>Move a reading list</h2>
      <p>
        Go to <Link href="/feeds?section=reading-lists">Sources</Link>, choose
        your export and check the preview before saving. If you have an old
        Pocket export, keep the original. Pocket can no longer create a new one.
      </p>
      <h2>Remove your account</h2>
      <p>
        Open <Link href="/account#delete-account">Settings → Account</Link> and
        choose Delete my account. In the iPhone and iPad app, start in Settings
        → Account, sign-in and deletion. Save a copy of anything you want to
        keep before typing DELETE and confirming. For privacy requests, use the
        email address above. Read the{" "}
        <Link href="/privacy">Privacy Policy</Link> for details.
      </p>
    </LegalPage>
  );
}
