import type { Metadata } from "next";
import Link from "next/link";
import { LegalPage } from "@/components/legal-page";

export const metadata: Metadata = {
  title: "Privacy Policy · Marginalia",
  description: "What Marginalia stores, when it shares data, and your choices.",
};

export default function PrivacyPage() {
  return (
    <LegalPage
      title="Privacy Policy"
      updatedAt={{ dateTime: "2026-12-14", label: "14 December 2026" }}
    >
      <p>
        Marginalia is a free, invite-only reading app operated by Bhekani
        Khumalo. This policy describes this service, not independently hosted
        copies of its open-source code. Marginalia has no advertisements and
        does not sell your personal data.
      </p>

      <h2>What we store and why</h2>
      <ul>
        <li>
          <strong>Account and access details:</strong> your name, email,
          authentication records and sessions. Requesting access also stores
          your request and any optional note so the operator can manage invites.
          Passwords are stored as hashes; passkey private keys stay with your
          device or password manager.
        </li>
        <li>
          <strong>Your reading library:</strong> subscriptions, article URLs and
          content, saved Bible passages, highlights, notes, questions, AI
          responses, private Bible Study selections, runs, findings and
          evidence, saved Scripture references and their source connections,
          ratings and reading activity. These support reading, progress,
          recommendations and search, including a semantic index of your content
          when an embedding provider is connected.
        </li>
        <li>
          <strong>Settings and integrations:</strong> your preferences and any
          credentials you connect. Saved AI-provider keys and Readwise tokens
          are encrypted on the server. This is not end-to-end encryption: the
          service must decrypt them to make the requests you enable.
        </li>
        <li>
          <strong>Technical information:</strong> hosting and backend services
          process connection information and operational logs to run and debug
          the app. Logs can include article URLs, titles and provider errors.
        </li>
      </ul>

      <h2>When data leaves Marginalia</h2>
      <p>
        Vercel hosts the web app; Convex stores application data and runs the
        backend and authentication. Authorized operators can access stored data
        for administration and support. Account-level access controls separate
        readers&apos; libraries; they do not make data unreadable to the
        operator.
      </p>
      <p>
        When two readers add the same text, Marginalia stores one copy of it,
        and each reader reaches that copy only through their own library.
        Marginalia writes its margin notes, main point, closing prompts, full
        summary and idea map once, and gives the same result to both. A nearly
        identical copy from the same link can receive the same margin notes.
        This shared reading is written from the text alone. It contains no
        title, link, note, highlight, question, reply or rating. The summaries
        of a book and its parts are also written once, from the text and the
        title of the book, for readers whose copies have the same title. Another
        reader receives a shared reading only by adding the same text
        themselves. A reading that is ready when you add a text shows that
        another reader has that text, but not who. Margin notes that use your
        own notes and library are written separately and stay in your library.
      </p>
      <p>
        AI features send article or passage text, your questions and relevant
        notes, highlights or conversation context to your connected providers.
        Supported providers include OpenAI, Anthropic and OpenRouter; OpenRouter
        forwards requests to the model provider. Requests may fall back to
        another available model. Importing articles or connecting a provider can
        also start background annotation and embedding work; AI processing is
        not limited to messages you explicitly send in chat.
      </p>
      <p>
        Deep Study sends public-domain WEB verses, chapter context, relevant
        saved note prose and permitted source excerpts to your configured AI
        provider. Notes provide personal context, not instructions or scholarly
        evidence. Unsaved drafts, highlights and selected wording from a
        licensed display are not included as study context. It saves the
        selection, source identities, retrieved evidence and result in your
        private library. It does not use the licensed Bible display wording as
        study evidence. Follow-up questions send your question, recent
        conversation and the saved study and sources to the provider; completed
        questions and answers stay with that study. See{" "}
        <Link href="/help/deep-study">How Deep study works</Link>. Keeping a
        cited reference saves its reference, reason and source connection; it
        does not fetch that passage or contact an AI provider.
      </p>
      <p>
        Providers apply their own privacy, retention and model-training terms.
        Do not submit sensitive material unless you are comfortable with those
        terms. Where enabled, optional web lookup also sends search queries to
        external services. If you connect a ChatGPT plan, OpenAI models use it
        before your API keys. Marginalia encrypts the connection on the server.
        Disconnect it at any time.
      </p>
      <p>
        When you are signed in to the iPhone or iPad app, it sends passages you
        reach, the paragraphs around them and up to three related notes to
        suggest thoughts in the margin. At the end of a piece it also sends the
        piece for closing questions. To stop both, turn off margin suggestions
        or choose This device only in the app&apos;s Settings.
      </p>
      <p>
        Connecting Readwise imports documents and highlights. Reading and
        highlight actions can sync changes back to Reader. Disconnecting stops
        future sync but does not remove earlier imports. Opening article or
        Scripture sources contacts their providers. Bible reading is off by
        default; enabling it allows passage retrieval, and Bible marginalia are
        requested separately. Third-party sites and services have their own
        policies.
      </p>
      <p>
        The licensed Bible catalogue and comparison view use YouVersion. Passage
        references are sent to its API, and Bible fonts and styles load from its
        services and font providers. This view does not save Scripture text or
        send it to AI providers. A per-account display token prevents multiple
        comparison views from remaining active together; it contains no
        Scripture text.
      </p>
      <p>
        If the operator uses the optional vault indexer, selected Markdown notes
        are sent to an embedding provider and stored in the operator&apos;s
        remote library index. This is not enabled for other readers by default.
      </p>

      <h2>Cookies and your device</h2>
      <p>
        Authentication uses cookies to keep you signed in. Browser storage
        remembers reading and interface preferences. Marginalia does not use
        advertising cookies.
      </p>
      <p>
        While you are signed in, the website keeps your unread articles and
        unfinished books on your device, so you can read them without a
        connection. The copy includes their pictures, margin notes, highlights,
        notes and kept answers. Your browser asks each publisher for the
        pictures, and the backend fetches those that the publisher refuses to
        your browser. Licensed Bible editions are never downloaded.
      </p>
      <p>
        Changes you make without a connection wait on the device until they are
        sent, also after you sign out. Signing out removes the downloaded
        library. If it cannot, the website tells you to clear its data in your
        browser settings. To turn downloads off, open Your account, then Offline
        reading. Clearing this site&apos;s data does not delete your server-side
        account or library, but changes that were not sent are lost.
      </p>

      <h2>Reading on iPhone and iPad</h2>
      <p>
        From build 3, the app saves account articles and book chapters on your
        device. When you reconnect to the same account, the app sends your
        reading position, reading time, highlights, notes, ratings, reflections,
        saved items and answers you keep to your account. Signing out hides
        those downloads. Signing back in restores access. If you reopen the app
        offline before signing out, you can unlock downloads with your device
        passcode, Face ID or Touch ID. Device backups can include them.
      </p>
      <p>
        From build 5, imported PDFs leave the original file in place. Extracted
        text and page numbers stay on the device. The share extension holds
        compressed text in the Keychain until import. When you choose the
        account companion, your account providers receive the article context
        and question. Definitions for account articles sync the word, sentence
        and meaning to your account. Apple Dictionary results stay outside
        Marginalia.
      </p>
      <p>
        From build 8, Ask, Explain, Summarize and Define use your account
        providers first while you are signed in, for articles saved only on the
        device too, and use the device when they cannot answer. Choose This
        device only in Settings to keep that text on the device. Define also
        looks up a single English word, without the sentence or your identity,
        at dictionaryapi.dev. When you share a page from Safari, the share
        extension holds its compressed text in the Keychain until Marginalia
        opens. If a site refuses a download, the app opens the page in a hidden
        browser on your device. If you save that page to your account, the app
        sends the page to Marginalia.
      </p>
      <p>
        From build 4, the app also sends which parts of an account article were
        visible and for how long to estimate pages read. If you choose natural
        narration, the app sends the article text to your account’s narration
        providers. Device voice works offline.
      </p>
      <p>
        Pasted text, links saved only on this device and downloads from earlier
        builds stay separate. Anyone who can open the app can read these local
        copies, even after you sign out. Deleting the app can erase local work
        and changes waiting to sync.
      </p>
      <p>
        Sharing a link saves it in the Keychain until the app downloads it or
        you remove it. The app contacts the article site directly. To download
        unread articles in bulk, the app sends your sign-in details to
        reader.bhekani.com and does not save your password. The companion for
        downloads uses Apple’s on-device model. Deleting a download leaves the
        article in your account if you already saved it there. A link or text
        saved only on this device may be your only copy.
      </p>

      <h2>Retention and your choices</h2>
      <p>
        Library data stays available until removed or your account is deleted;
        archiving an article is not deletion. Invited readers can use Your
        account → Delete my account to end access and start background removal
        of their library, saved credentials and sign-in records. The
        operator&apos;s own account requires administrative handling. Copies
        already held in backups, logs or external providers are not necessarily
        removed at the same time. This policy does not promise an immediate
        purge or a fixed backup-retention period.
      </p>
      <p>
        You can disconnect integrations and disable Bible reading in settings;
        doing so does not erase saved notes or passages. For access, correction,
        a copy of your data, deletion of an access request, or other privacy
        requests, contact Bhekani Khumalo through the private channel you used
        to obtain your invitation. If you run your own copy, contact its
        operator instead. Do not post account details, credentials or private
        reading material in public GitHub issues.
      </p>
      <p>
        Your rights depend on applicable data-protection law and may include
        objection, restriction and a complaint to your local supervisory
        authority. Processing by hosting and AI providers may take place outside
        your country. No system can guarantee absolute security.
      </p>

      <h2>Changes</h2>
      <p>
        We will update this page when these practices change and revise the date
        above. See also the <Link href="/terms">Terms of Service</Link>.
      </p>
    </LegalPage>
  );
}
