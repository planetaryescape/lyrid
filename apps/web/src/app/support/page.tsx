import type { Metadata } from "next";
import Link from "next/link";
import { LegalPage } from "@/components/legal-page";

export const metadata: Metadata = {
  title: "Support · Marginalia",
  description: "Get help with your library, offline reading, voice or account.",
};

export default function SupportPage() {
  return (
    <LegalPage title="Support" updatedAt={null}>
      <p>
        Email Bhekani Khumalo at{" "}
        <a href="mailto:marginalia@bhekani.com">marginalia@bhekani.com</a>.
        Include your device, app build or browser, and what happened. Leave out
        passwords, recovery codes, API keys and private reading material.
      </p>
      <h2>If you can’t sign in</h2>
      <p>
        Try your passkey or password on the <Link href="/">sign-in page</Link>.
        If you’ve lost access, write from the email address you used for your
        invitation. You can still read local copies in the iPhone and iPad app.
      </p>
      <h2>Before you go offline</h2>
      <p>
        Open each download in the iPhone or iPad app. In Settings, preview the
        device voice and check your on-device models. If you want Gemma 4,
        download it while you have a connection and test it with a passage. Keep
        your account signed in so you can unlock your downloads offline.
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
        definition menu. You choose what to share. Marginalia doesn’t attach the
        passage or answer.
      </p>
      <h2>Save a page or book</h2>
      <p>
        In Safari, tap Share and choose Marginalia. Choose Done to keep the page
        or Undo to take it back. Open Downloads in Marginalia and check the
        article before you go offline. If Safari shares only a link, Marginalia
        needs a connection to get the text.
      </p>
      <p>
        For a book, tap Add and choose Open PDF or EPUB. A PDF needs selectable
        text. An EPUB needs a connection and an account. Check the filename and
        choose Add to account to upload it.
      </p>
      <h2>Return from a widget</h2>
      <p>
        Add Continue reading to your Home Screen or Lock Screen. Tap the title
        to return to the article. On the Home Screen, tap the headphones to hear
        it. In Control Center, Read aloud controls the current reading session.
      </p>
      <h2>If the site asks for a browser</h2>
      <p>
        On iPhone or iPad, choose Open page on the waiting download. When the
        article appears, choose Review text. If you can only read it in Safari,
        copy the article and choose Paste text. For a link in your account,
        review the text and choose Save to account. On the web, open the failed
        link in Saved and choose Paste article text.
      </p>
      <h2>If speech stops</h2>
      <p>
        Try Device voice. On iPhone or iPad, install more voices in Settings →
        Accessibility → Read &amp; Speak → Voices. Account voices need a
        connection. Check the service and key you chose in{" "}
        <Link href="/account#voice-providers">Your account</Link>.
      </p>
      <h2>Move a reading list</h2>
      <p>
        Go to <Link href="/feeds?section=reading-lists">Sources</Link>, choose
        your export and check the preview before saving. If you have an old
        Pocket export, keep the original. Pocket can no longer create a new one.
      </p>
      <h2>Remove your account</h2>
      <p>
        If you have an invitation account, open{" "}
        <Link href="/account#delete-account">Your account</Link> and choose
        Delete my account. In the iPhone and iPad app, start in Settings →
        Account, sign-in and deletion. Save a copy of anything you want to keep
        before typing DELETE and confirming. For privacy requests, use the email
        address above. Read the <Link href="/privacy">Privacy Policy</Link> for
        details.
      </p>
    </LegalPage>
  );
}
