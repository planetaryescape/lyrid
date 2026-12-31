// @vitest-environment happy-dom
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import PrivacyPage, { metadata as privacyMetadata } from "@/app/privacy/page";
import SupportPage, { metadata as supportMetadata } from "@/app/support/page";
import TermsPage, { metadata as termsMetadata } from "@/app/terms/page";

vi.mock("@/lib/operator", () => ({
  OPERATOR_NAME: "Sample Operator",
  OPERATOR_EMAIL: "help@example.com",
}));

describe("public legal notices", () => {
  it("explains how the sign-in host estimates location", () => {
    const document = new DOMParser().parseFromString(
      renderToStaticMarkup(<PrivacyPage />),
      "text/html",
    );
    const notice = document
      .querySelector('main a[href="https://vercel.com/legal/privacy-notice"]')
      ?.closest("p");
    expect(notice?.textContent).toContain("your IP address");
    expect(notice?.textContent).toContain("your city and country");
  });

  it("explains which words are saved with a Bible note or read aloud", () => {
    const document = new DOMParser().parseFromString(
      renderToStaticMarkup(<PrivacyPage />),
      "text/html",
    );
    const text = document.querySelector("main article")?.textContent;
    expect(text).toContain("saves the words you select");
    expect(text).toContain("public-domain World English Bible");
  });

  it("takes readers from highlighting help to the extension’s privacy policy", () => {
    const support = new DOMParser().parseFromString(
      renderToStaticMarkup(<SupportPage />),
      "text/html",
    );
    const privacy = new DOMParser().parseFromString(
      renderToStaticMarkup(<PrivacyPage />),
      "text/html",
    );
    const link = support.querySelector<HTMLAnchorElement>(
      'main a[href="/privacy#capture"]',
    );
    expect(link?.hash).toBe("#capture");
    expect(privacy.querySelector("#capture + p")?.textContent).toContain(
      "160 characters",
    );
    expect(
      privacy.querySelector("main #capture ~ p a[href$='/capture-privacy.md']")
        ?.textContent,
    ).toBe("Lyrid Capture privacy policy");
  });

  it.each([PrivacyPage, TermsPage])("names whoever runs this copy", (Page) => {
    const html = renderToStaticMarkup(<Page />);
    expect(html).toContain("Sample Operator");
    expect(html).not.toMatch(/invit/i);
  });

  it.each([
    [PrivacyPage, privacyMetadata, "Privacy Policy"],
    [TermsPage, termsMetadata, "Terms of Service"],
    [SupportPage, supportMetadata, "Support"],
  ] as const)(
    "renders a readable notice with navigation",
    (Page, metadata, title) => {
      const html = renderToStaticMarkup(<Page />);
      const document = new DOMParser().parseFromString(html, "text/html");
      expect(document.querySelector("main h1")?.textContent).toBe(title);
      expect(metadata.title).toBe(`${title} · Lyrid`);
      expect(document.querySelector('header a[href="/"]')?.textContent).toBe(
        "Lyrid",
      );
      expect(
        document.querySelector('footer a[href="/privacy"]')?.textContent,
      ).toBe("Privacy Policy");
      expect(
        document.querySelector('footer a[href="/support"]')?.textContent,
      ).toBe("Support");
      expect(
        document.querySelector('main a[href="mailto:help@example.com"]')
          ?.textContent,
      ).toBe("help@example.com");
      expect(
        document.querySelector('footer a[href="/terms"]')?.textContent,
      ).toBe("Terms of Service");
    },
  );
});
