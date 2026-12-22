import type { Metadata } from "next";
import Link from "next/link";
import { LegalPage } from "@/components/legal-page";
import { OperatorContact } from "@/components/operator-contact";
import { SOURCE_URL } from "@/components/source-link";
import { OPERATOR_NAME } from "@/lib/operator";

export const metadata: Metadata = {
  title: "Terms of Service · Lyrid",
  description: "The terms for using Lyrid and its connected services.",
};

export default function TermsPage() {
  return (
    <LegalPage
      title="Terms of Service"
      updatedAt={{ dateTime: "2026-12-22", label: "22 December 2026" }}
    >
      <p>
        These terms govern the Lyrid reading service operated by {OPERATOR_NAME}
        . By using the service, you agree to these terms. If you do not agree,
        do not use it. Independently hosted copies may have different operators
        and terms.
      </p>

      <h2>Access and cost</h2>
      <p>
        Lyrid is free and has no ads. You can use the local reader on iPhone or
        iPad without signing in. Anyone can create an account here while sign-up
        is open. An account does not guarantee permanent access, and we can
        limit how much new accounts store. AI, voice and other connected
        services may charge you under their own terms. Connecting a key can
        start background work, including indexing imported articles. You pay any
        provider charges. A ChatGPT connection covers eligible reading requests
        in Lyrid. Account voices use a separate service.
      </p>
      <p>
        Keep your account, passkeys, recovery codes and API tokens secure. Do
        not share your credentials. Tell the operator if you believe your
        account has been compromised.
      </p>

      <h2>Acceptable use</h2>
      <p>
        Use the service lawfully and only with content you are entitled to
        access and process. Do not bypass publisher restrictions or paywalls,
        access another reader&apos;s data, probe or disrupt the service,
        distribute malware, or misuse connected providers. You are responsible
        for the material you import and the permissions needed to send it to
        external services.
      </p>

      <h2>Pages you share</h2>
      <p>
        A share link publishes a page. Show the full text only if you wrote it
        or have permission to republish it. You are responsible for what your
        links show. Anyone can report a shared page, and the operator can take
        it down.
      </p>

      <h2>Your content and third-party rights</h2>
      <p>
        You keep the rights you hold in your own notes and other original
        contributions. You allow Lyrid and its service providers to store,
        process and display that material as needed to provide the features you
        use, including connected AI and synchronization features described in
        the <Link href="/privacy">Privacy Policy</Link>.
      </p>
      <p>
        Articles, Bible translations and other imported material remain subject
        to their owners&apos; copyright and license terms. Access through Lyrid
        does not grant redistribution, bulk downloading, model training or other
        rights beyond those licenses. Translation availability and permitted
        storage or AI use can differ by provider. Do not remove required
        attribution. AI commentary is separate from the source text and is not
        an official publisher annotation or endorsement.
      </p>
      <p>
        Lyrid&apos;s source code is available under the licenses in its{" "}
        <a href={SOURCE_URL}>source repository</a>. Those software licenses do
        not license imported articles, Scripture or other readers&apos; data.
      </p>

      <h2>AI and connected services</h2>
      <p>
        AI-generated annotations, explanations, summaries and recommendations
        can be inaccurate, incomplete or misleading. Check the original text and
        cited sources. They are reading aids, not professional advice or
        authoritative religious interpretation. You decide whether and how to
        rely on them.
      </p>
      <p>
        Deep Study uses the selected World English Bible text and the sources
        disclosed with each result. Its source records identify retrieved
        material and its limits; they do not independently verify every
        free-form claim. Do not treat a printed-edition comparison as a claim
        about a particular manuscript or an original reading.
      </p>
      <p>
        Connected services have their own terms, privacy practices, usage limits
        and charges. They may change or become unavailable. Disconnecting an
        integration does not necessarily delete information already imported or
        sent to that provider.
      </p>

      <h2>Availability and ending access</h2>
      <p>
        The service is provided as available, without a promise of uninterrupted
        operation, error-free output or permanent storage. Keep separate copies
        of important material. We may change features or suspend access to
        protect the service, comply with law or address misuse.
      </p>
      <p>
        You may stop using Lyrid at any time. Readers can delete their accounts
        in Settings → Account. See the Privacy Policy for how deletion and
        retained copies are handled. For help or a dispute, contact{" "}
        <OperatorContact />.
      </p>

      <h2>Responsibility and changes</h2>
      <p>
        To the extent permitted by applicable law, the service is provided
        without warranties and the operator is not responsible for losses caused
        by outages, data loss, third-party services or reliance on AI output.
        Nothing in these terms excludes rights or liability that cannot legally
        be excluded.
      </p>
      <p>
        Changes to these terms will be posted here with an updated date. Review
        the current terms before continuing to use the service after a change.
      </p>
    </LegalPage>
  );
}
