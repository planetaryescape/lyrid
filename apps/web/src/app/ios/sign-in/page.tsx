import type { Metadata } from "next";
import { IosPasskeySignIn } from "@/components/ios-passkey-sign-in";

export const metadata: Metadata = { robots: { index: false, follow: false } };

export default function IosSignInPage() {
  return <IosPasskeySignIn />;
}
