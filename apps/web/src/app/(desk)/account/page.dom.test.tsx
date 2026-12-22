// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({
  changePassword: vi.fn(),
  replace: vi.fn(),
  confirmed: vi.fn(),
}));
vi.mock("sonner", () => ({ toast: { success: calls.confirmed } }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/account",
  useRouter: () => ({ replace: calls.replace }),
}));
vi.mock("convex/react", () => ({
  useQuery: () => ({ email: "r@example.com", isOwner: true }),
  useMutation: () => vi.fn(),
}));
vi.mock("@/lib/auth-client", () => ({
  authClient: {
    useSession: () => ({ data: { user: { email: "r@example.com" } } }),
    useListPasskeys: () => ({ data: [], refetch: vi.fn() }),
    changePassword: calls.changePassword,
  },
}));

import AccountPage from "./page";

let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  calls.changePassword.mockReset().mockResolvedValue({});
  calls.replace.mockReset();
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  window.location.hash = "";
});

const render = () => act(async () => root.render(<AccountPage />));
const button = (name: string) =>
  [...container.querySelectorAll("button")].find(
    (el) => el.textContent === name,
  ) as HTMLButtonElement;
const type = (label: string, value: string) =>
  act(async () => {
    const field = [...container.querySelectorAll("label")]
      .find((el) => el.textContent === label)
      ?.querySelector("input") as HTMLInputElement;
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set?.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });

it("asks for the current and the new password in one form", async () => {
  await render();
  expect(container.querySelector("input[type=password]")).toBeNull();
  await act(async () => button("Change password").click());
  await type("Current password", "old-password-1234");
  await type("New password", "too-short");
  expect(button("Save new password").disabled).toBe(true);
  await type("New password", "new-password-1234");
  await act(async () => button("Save new password").click());
  expect(calls.changePassword).toHaveBeenCalledWith({
    currentPassword: "old-password-1234",
    newPassword: "new-password-1234",
    revokeOtherSessions: true,
  });
  expect(calls.confirmed).toHaveBeenCalledWith(
    "Password changed. Other sessions have been signed out.",
  );
  expect(container.querySelector("input[type=password]")).toBeNull();
});

it("keeps what was typed when the change is refused", async () => {
  calls.changePassword.mockResolvedValue({ error: { message: "no" } });
  await render();
  await act(async () => button("Change password").click());
  await type("Current password", "wrong-password-1");
  await type("New password", "new-password-1234");
  await act(async () => button("Save new password").click());
  expect(container.textContent).toContain("Couldn't change your password.");
  expect(container.querySelectorAll("input[type=password]")).toHaveLength(2);
});

it("sends links to the old AI and voice sections to their new page", async () => {
  window.location.hash = "#voice-providers";
  await render();
  expect(calls.replace).toHaveBeenCalledWith(
    "/account/services#voice-providers",
  );
});
