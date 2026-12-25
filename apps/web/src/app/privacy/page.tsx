import type { Metadata } from "next";
import Link from "next/link";
import { LegalPage } from "@/components/legal-page";
import { OperatorContact } from "@/components/operator-contact";
import { OPERATOR_NAME } from "@/lib/operator";

export const metadata: Metadata = {
  title: "Privacy Policy · Lyrid",
  description: "What Lyrid stores, when it shares data, and your choices.",
};

function CapturePrivacy() {
  return (
    <section aria-labelledby="capture" className="space-y-5">
      <h2 id="capture">Saving from Chrome</h2>
      <p>
        Lyrid Capture uses the server you choose. When you highlight or save a
        note, that server receives your selection and up to 160 characters on
        either side to locate it. Saving a note also sends the words you wrote.
        The site can see your selection. You write your note in the extension’s
        own editor. An unsaved draft lives only in memory.
      </p>
      <p>
        The{" "}
        <a href="https://github.com/planetaryescape/lyrid/blob/main/docs/capture-privacy.md">
          Lyrid Capture privacy policy
        </a>{" "}
        explains which page addresses the extension can check, what it keeps in
        your browser and how to revoke access.
      </p>
    </section>
  );
}

export default function PrivacyPage() {
  return (
    <LegalPage
      title="Privacy Policy"
      updatedAt={{ dateTime: "2026-12-22", label: "22 December 2026" }}
    >
      <p>
        This Lyrid service is run by {OPERATOR_NAME}. You can read on your
        iPhone or iPad without an account. The library here is free, and anyone
        can create an account. Independent copies have their own operators. We
        have no ads and we don’t sell your personal data.
      </p>

      <h2>What we store and why</h2>
      <ul>
        <li>
          We use your name and email to run your account. If you asked for
          access before sign-up opened, we still hold that request until you ask
          us to remove it. Sign-in records can include your IP address, browser
          and device details. We hash passwords. Your passkey private keys stay
          with your device or password manager.
        </li>
        <li>
          Your account can hold subscriptions, article links, files and text,
          saved passages, notes, highlights, questions, answers you keep,
          definitions, study results and reading history. We use your ratings
          and reading activity to suggest what to read and to measure which
          suggestions help. We can store search terms and numerical
          representations of searches and content to find related material.
        </li>
        <li>
          We store your settings and encrypt saved provider keys and connection
          tokens on the server. The service decrypts them when it contacts the
          providers you enable.
        </li>
        <li>
          We keep import failures and technical logs to diagnose problems. These
          can include article URLs, titles, request identifiers, response times
          and provider errors.
        </li>
      </ul>

      <h2>When data leaves Lyrid</h2>
      <p>
        Vercel hosts the website and the sign-in page in the iPhone and iPad
        app. It uses your IP address to estimate your city and country for
        network security. Lyrid does not request your GPS location. See{" "}
        <a href="https://vercel.com/legal/privacy-notice">
          Vercel’s privacy notice
        </a>
        .
      </p>
      <p>
        Convex stores application data and runs the backend and authentication.
        Account permissions separate readers’ libraries. Authorized operators
        can access stored data for support and administration.
      </p>
      <p>
        When you create a share link for an article, anyone with the link can
        read it without an account. You choose whether it shows your highlights,
        notes, kept answers and reflection, only Lyrid’s notes and summary, or
        no notes. It shows the full text only if you confirm that you may
        republish it. Lyrid leaves out margin notes that can quote your other
        notes until you include them, and removes unsubscribe and tracking links
        and your account email from the text. The link shows later changes until
        you turn it off or delete the article. A person who added the article to
        their own Lyrid keeps that copy. When someone reports a shared page, the
        operator sees the report, the page and your account email, and can take
        the page down. If you then delete the article, Lyrid keeps its title and
        coded copies of its address and text, so that it can’t be shared again.
        They go when the operator puts the page back or you delete your account.
      </p>
      <p>
        When two readers add the same text, Lyrid stores one copy of it, and
        each reader reaches that copy only through their own library. Lyrid
        writes its margin notes, main point, closing prompts, full summary, idea
        map, search vectors and prepared read-aloud text once, and gives the
        same result to both. A nearly identical copy from the same link can
        receive the same margin notes. This shared reading is written from the
        text alone. It contains no title, link, note, highlight, question, reply
        or rating. The summaries of a book and its parts are also written once,
        from the text and the title of the book, for readers whose copies have
        the same title. Another reader receives a shared reading only by adding
        the same text themselves. A reading that is ready when you add a text
        shows that another reader has that text, but not who. Margin notes that
        use your own notes and library are written separately and stay in your
        library.
      </p>
      <p>
        When you enable an online model, it can receive reading text, questions,
        recent conversation, notes and highlights. We support OpenAI, including
        eligible ChatGPT plans, Anthropic and OpenRouter. OpenRouter forwards
        requests to the model provider. If a model can’t answer, Lyrid can try
        another connected model. Connecting a provider or adding reading
        material can start automatic annotations and indexing. These can use
        provider credits even when you haven’t asked a question.
      </p>
      <p>
        Account voices send passages to your selected speech service. This can
        be xAI, Deepgram, OpenRouter and its voice providers, or the configured
        OpenAI-compatible service you choose. A separate text model may prepare
        the passages first. Device speech uses an installed voice or an English
        voice that runs on your device. The web reader downloads the voice files
        from this site. If you turn on AI text preparation for that voice, it
        also sends passages to a connected model. Reading aloud uses text. It
        doesn’t record your microphone.
      </p>
      <p>
        English dictionary lookup runs on your device. The web reader requests
        the same dictionary file for everyone. That request leaves out your
        selected word and the page you’re reading. An AI explanation uses the
        model settings described above. For the operator’s own online AI
        definitions, Lyrid also checks the word alone at dictionaryapi.dev.
      </p>
      <p>
        When online help is unavailable, a model in your browser can answer
        questions about the open text. If you choose Download under Offline
        answers, Hugging Face receives your IP address and a request for the
        model file. It doesn’t receive your questions or passages. Your browser
        stores the file until you remove it or the browser clears site data.
      </p>
      <p>
        When a model defines a word, Lyrid saves the word, its sentence and its
        meaning to your account. Using the built-in dictionary alone leaves no
        lookup history. If you keep an answer, we also save your follow-ups.
        Offline changes sync when you reconnect. We keep on-device conversations
        out of online follow-ups, AI search and generated suggestions.
        Disconnect a provider in Settings → AI and voices to stop new requests
        through that connection.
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
        external services. If you connect a ChatGPT plan on your device, your
        device keeps the sign-in tokens. You can disconnect at any time.
      </p>
      <p>
        When you are signed in to the iPhone or iPad app, it sends passages you
        reach, the paragraphs around them and up to three related notes to
        suggest thoughts in the margin. At the end of a piece it also sends the
        piece for closing questions. To stop both, turn off margin suggestions
        or choose This device only in the app&apos;s Settings.
      </p>
      <p>
        Your browser reads a reading-list export locally. When you confirm an
        import, it sends the selected links and metadata to your account,
        including notes if you selected them. We fetch articles from their
        publishers. An indexing provider may receive article text. A connected
        Instapaper account can supply bookmarks for import. Readwise can supply
        documents, including newsletters, and highlights. Reading and highlight
        actions can sync changes back to Readwise Reader. Disconnecting stops
        future sync and leaves earlier imports in place.
      </p>
      <p>
        Opening an article or Scripture source contacts its provider. Bible
        reading is off by default. Enabling it allows passage retrieval. You
        request Bible margin notes separately. Third-party services have their
        own policies.
      </p>
      <p>
        The licensed Bible catalogue and comparison view use YouVersion. Passage
        references are sent to its API, and Bible fonts and styles load from its
        services and font providers. When you highlight a passage or attach a
        note, Lyrid saves the words you select with it. Listening, voice
        previews and study tools use the public-domain World English Bible. A
        temporary code keeps one comparison open per account. It contains no
        Scripture text.
      </p>
      <p>
        If the operator uses the optional vault indexer, selected Markdown notes
        are sent to an embedding provider and stored in the operator&apos;s
        remote library index. This is not enabled for other readers by default.
      </p>

      <CapturePrivacy />

      <h2>Cookies and your device</h2>
      <p>
        Authentication uses cookies to keep you signed in. Browser storage
        remembers reading and interface preferences. Lyrid does not use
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
        browser settings. To turn downloads off, open Settings → This device.
        Clearing this site&apos;s data does not delete your server-side account
        or library, but changes that were not sent are lost.
      </p>

      <h2>Reading on iPhone and iPad</h2>
      <p>
        The app stores downloaded articles and book chapters on your device.
        When you reconnect to the same account, the app syncs reading position,
        highlights, notes, ratings, reflections, definitions and answers you
        choose to sync. Reading time and page counts are off by default. Turn on
        Count reading time and pages in Settings to share reading time and the
        parts of each article you saw for goals and stats. Turn it off to stop
        sharing future counts. Your place still syncs, including the time of
        that update. Signing out hides account downloads. Signing back in
        restores access. If you go offline while signed in, you can unlock
        downloads with your passcode, Face ID or Touch ID. Device backups can
        include these copies.
      </p>
      <p>
        The share extension holds links, Safari page copies and compressed PDF
        text in the Keychain until import or removal. Your device contacts sites
        directly for shared links. If a download fails, the app can try again in
        a private browser on your device. Open page saves a local copy when the
        article appears. If you add a link to your account, Lyrid can also send
        the title and article text from your device when the server can’t read
        the page. Local copies of pasted text, links and files remain readable
        to anyone who can open the app, even after you sign out.
      </p>
      <p>
        When you sign in, Ask, Explain, Summarize and Define can send the title,
        your question and reading text to your account models, including text
        from local articles. Choose This device only in Settings to process
        questions locally. Lyrid tries Gemma if installed, then Apple’s model
        when available. With This device only, Ask your library searches your
        downloads and topic search is off. Searching your account by title or
        text still sends the search to Lyrid. Your online voice and automatic
        processing of the account library have separate settings. Account notes,
        definitions and answers you keep can still sync. The English dictionary
        works offline. Looking up a word in the built-in dictionary alone
        doesn’t send the word to a provider.
      </p>
      <p>
        Open on this device only keeps the text and page numbers of a PDF on
        your device. If you add a PDF from the share sheet to your account,
        Lyrid sends its title and text. When you choose to upload a PDF or EPUB
        from Files, Lyrid sends the file and its name to your account to prepare
        it for reading. Spotlight can index article text and notes on your
        device. Widgets and shortcuts can show titles on your Home Screen or
        Lock Screen.
      </p>
      <p>
        If you choose to download Gemma, your device contacts Hugging Face and
        its file hosts. They receive the model request and connection details
        such as your IP address. The model download contains no reading
        material. You can remove the model in Settings. Device voice works
        offline.
      </p>

      <h2>Retention and your choices</h2>
      <p>
        Archiving keeps your article. To delete your account, open Settings →
        Account → Delete my account, type DELETE and confirm. Access ends
        immediately and we remove the library, saved credentials and sign-in
        records in the background. The operator handles their own account
        separately. Deleting your account in the iOS app also removes that
        account’s downloads on this device, including unsynced changes. Copies
        on other devices, in backups, logs and external services can outlast
        account deletion. Removing the app can erase local work.
      </p>
      <p>
        For access, correction, a copy of your data, removal of an access
        request or other privacy questions, contact <OperatorContact />. If you
        use an independent copy, contact its operator. Keep credentials and
        personal reading material out of email and public issues.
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
